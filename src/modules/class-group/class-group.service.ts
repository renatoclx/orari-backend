import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "../../../generated/prisma/client";
import {
  AppointmentStatus,
  PeopleType,
  WeekDay,
} from "../../../generated/prisma/enums";
import { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { normalizeForSearch } from "../../common/text/normalize-for-search";
import {
  formatMinutes,
  formatTimeOfDay,
  minutesOf,
  parseTimeOfDay,
} from "../../common/time/time-of-day";
import { toZonedParts, zonedToUtc } from "../../common/time/time-zone";
import { PrismaService } from "../../prisma/prisma.service";
import { BusinessHourService } from "../business-hour/business-hour.service";
import { CompanyService } from "../company/company.service";
import { PeopleService } from "../people/people.service";
import { ServiceService } from "../service/service.service";
import { ClassGroupDayDto } from "./dto/class-group-day.dto";
import { occursOn } from "../recurring-appointment/plan-schedule-change";
import { CreateClassGroupDto } from "./dto/create-class-group.dto";
import {
  FindClassGroupsQueryDto,
  type ClassGroupSortKey,
} from "./dto/find-class-groups-query.dto";
import { UpdateClassGroupDto } from "./dto/update-class-group.dto";
import { formatZonedDateTime, WEEK_DAY_LABEL } from "./class-group-schedule";
import { buildOrderBy, type SortDir } from "../../common/sort/build-order-by";
import {
  activeFlagFirst,
  byNormalizedName,
  nullsLast,
} from "../../common/sort/common-orders";
import { isForeignKeyViolation } from "../../prisma/prisma-errors";

// Serviço, profissional e dias vêm junto com a turma; a coluna de busca fica de fora.
// Mudança de horários ou de profissional já conferida (ver planScheduleChange).
type ScheduleChange = {
  days: ClassGroupDayDto[];
  removed: ClassGroupDayDto[];
  professionalId: string;
  timeZone: string;
};

const withDetails = {
  omit: { normalizedName: true },
  include: {
    service: {
      select: { id: true, name: true, color: true, duration: true },
    },
    professional: { select: { id: true, name: true, photoUrl: true } },
    days: {
      select: { weekDay: true, startTime: true },
      orderBy: [{ weekDay: "asc" }, { startTime: "asc" }],
    },
    // Vínculos que impedem a exclusão (ver remove).
    _count: { select: { sessions: true, recurringAppointments: true } },
  },
} satisfies Prisma.ClassGroupDefaultArgs;

type ClassGroupWithDetails = Prisma.ClassGroupGetPayload<typeof withDetails>;

export interface ClassGroupDayResponse {
  weekDay: WeekDay;
  startTime: string;
  // Calculado: o início mais a duração do serviço.
  endTime: string;
}

export type ClassGroupResponse = Omit<
  ClassGroupWithDetails,
  "days" | "_count"
> & {
  days: ClassGroupDayResponse[];
  /** Inativa e sem sessões nem alunos fixos: pode ser excluída. */
  deletable: boolean;
};

const LINKED_CLASS_GROUP =
  "A turma tem alunos ou sessões registradas: ela pode ficar inativa, mas não pode ser excluída";

/**
 * Recorrências (avulsas ou de plano) encaixadas na turma: os alunos fixos.
 * Leitura direta da tabela da recorrência: o RecurringAppointmentModule já
 * importa este módulo, e o caminho inverso criaria um ciclo.
 */
const memberSelect = {
  id: true,
  client: { select: { id: true, name: true, photoUrl: true } },
  clientPlan: { select: { id: true, plan: { select: { name: true } } } },
  days: {
    select: { weekDay: true, startTime: true },
    orderBy: [{ weekDay: "asc" }, { startTime: "asc" }],
  },
} satisfies Prisma.RecurringAppointmentSelect;

// Aluno fixo da turma: um item por recorrência (um cliente pode ter duas na mesma turma).
export interface ClassGroupMember {
  recurringAppointmentId: string;
  client: { id: string; name: string; photoUrl: string | null };
  // De onde vem a vaga fixa: recorrência avulsa ou agenda de um plano contratado.
  origin: "RECURRENCE" | "PLAN";
  clientPlan: { id: string; planName: string } | null;
  // Os horários da turma em que o aluno está.
  days: { weekDay: WeekDay; startTime: string }[];
}

// Horário de um dia da turma em minutos desde a meia-noite (o fim pode passar de 24h).
interface WeeklySlot {
  weekDay: WeekDay;
  start: number;
  end: number;
}

/**
 * Turmas fixas (ver docs/turmas.md): um horário semanal de atendimento em turma,
 * com vagas. Pertencem à empresa do usuário autenticado; as de outras empresas
 * se comportam como inexistentes (404). Só o ADMIN as gerencia (restrito no
 * controller).
 *
 * Serviço, profissional e dias não mudam depois do cadastro. Não há exclusão: a
 * turma é inativada e pode ser reativada.
 */
// Ordem por coluna da listagem. O nome da turma é opcional: sem nome vai para
// o fim; serviço e profissional pelo nome deles; o status (isActive) e as
// demais desempatam pelo nome.
const groupName = (dir: SortDir) => nullsLast("normalizedName", dir);
const CLASS_GROUP_ORDER: Record<
  ClassGroupSortKey,
  (dir: SortDir) => Prisma.ClassGroupOrderByWithRelationInput[]
> = {
  name: (dir) => [groupName(dir)],
  service: (dir) => [{ service: byNormalizedName(dir) }, groupName("asc")],
  professional: (dir) => [
    { professional: byNormalizedName(dir) },
    groupName("asc"),
  ],
  capacity: (dir) => [{ capacity: dir }, groupName("asc")],
  status: (dir) => [activeFlagFirst(dir), groupName("asc")],
};

@Injectable()
export class ClassGroupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly serviceService: ServiceService,
    private readonly peopleService: PeopleService,
    private readonly businessHourService: BusinessHourService,
    private readonly companyService: CompanyService,
  ) {}

  async create(
    dto: CreateClassGroupDto,
    companyId: string,
  ): Promise<ClassGroupResponse> {
    const { days, ...data } = dto;
    const duration = await this.ensureServiceAcceptsClasses(
      dto.serviceId,
      companyId,
    );
    await this.ensureProfessional(dto.professionalId, companyId);

    const slots = this.toSlots(days, duration);
    this.ensureSlotsDoNotOverlap(slots);
    await this.ensureSlotsWithinBusinessHours(slots, companyId);
    await this.ensureProfessionalIsFree(dto.professionalId, slots);

    const classGroup = await this.prisma.classGroup.create({
      data: {
        ...data,
        normalizedName: dto.name ? normalizeForSearch(dto.name) : null,
        companyId,
        days: {
          create: days.map(({ weekDay, startTime }) => ({
            weekDay,
            startTime: parseTimeOfDay(startTime),
          })),
        },
      },
      ...withDetails,
    });

    return this.toResponse(classGroup);
  }

  async findAll(
    {
      page,
      limit,
      name,
      isActive,
      serviceId,
      professionalId,
      from,
      to,
      sortBy,
      sortDir,
    }: FindClassGroupsQueryDto,
    companyId: string,
  ): Promise<PaginatedResult<ClassGroupResponse>> {
    const where: Prisma.ClassGroupWhereInput = {
      companyId,
      isActive,
      serviceId,
      professionalId,
      normalizedName: name ? { contains: normalizeForSearch(name) } : undefined,
      createdAt: await this.createdAtFilter(from, to, companyId),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.classGroup.findMany({
        where,
        ...withDetails,
        orderBy: buildOrderBy(CLASS_GROUP_ORDER, sortBy, sortDir, "name"),
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.classGroup.count({ where }),
    ]);

    return {
      items: items.map((classGroup) => this.toResponse(classGroup)),
      total,
      page,
      limit,
    };
  }

  async findOne(id: string, companyId: string): Promise<ClassGroupResponse> {
    return this.toResponse(await this.findInCompany(id, companyId));
  }

  /**
   * Alunos fixos: recorrências ativas encaixadas na turma, sem saída, e ainda
   * no período (data final a partir de hoje, no fuso da empresa; a recorrência
   * de plano vencido continua ativa, porque nada a encerra). Sem paginação:
   * a lista é limitada pelas vagas da turma. Ordem pelo nome do cliente.
   */
  async findMembers(
    id: string,
    companyId: string,
  ): Promise<ClassGroupMember[]> {
    await this.findInCompany(id, companyId);

    const timeZone = await this.companyService.getTimeZone(companyId);
    const { year, month, day } = toZonedParts(new Date(), timeZone);
    // endDate é data pura (coluna date): compara com o dia de hoje, à meia-noite UTC.
    const today = new Date(Date.UTC(year, month - 1, day));

    const recurrences = await this.prisma.recurringAppointment.findMany({
      where: {
        companyId,
        classGroupId: id,
        isActive: true,
        classLeftAt: null,
        // Recorrências antigas sem data final continuam valendo.
        OR: [{ endDate: null }, { endDate: { gte: today } }],
      },
      select: memberSelect,
      orderBy: [{ client: { name: "asc" } }, { id: "asc" }],
    });

    return recurrences.map((recurrence) => ({
      recurringAppointmentId: recurrence.id,
      client: recurrence.client,
      origin: recurrence.clientPlan ? "PLAN" : "RECURRENCE",
      clientPlan: recurrence.clientPlan
        ? {
            id: recurrence.clientPlan.id,
            planName: recurrence.clientPlan.plan.name,
          }
        : null,
      days: recurrence.days.map((day) => ({
        weekDay: day.weekDay,
        startTime: formatTimeOfDay(day.startTime),
      })),
    }));
  }

  async update(
    id: string,
    dto: UpdateClassGroupDto,
    companyId: string,
  ): Promise<ClassGroupResponse> {
    const current = await this.findInCompany(id, companyId);
    const { days, professionalId, ...data } = dto;
    const change = await this.planScheduleChange(
      current,
      { days, professionalId, isActive: dto.isActive },
      companyId,
    );

    // Reativar confere tudo de novo: serviço, profissional, funcionamento e
    // outras turmas do profissional podem ter mudado enquanto estava inativa.
    if (dto.isActive === true && !current.isActive) {
      await this.ensureCanReactivate(
        {
          ...current,
          professionalId: change?.professionalId ?? current.professionalId,
          days: (change?.days ?? []).length
            ? change!.days.map((day) => ({
                weekDay: day.weekDay,
                startTime: parseTimeOfDay(day.startTime),
              }))
            : current.days,
        },
        companyId,
      );
    }

    const classGroup = await this.prisma.$transaction(async (tx) => {
      if (change) await this.applyScheduleChange(tx, id, change);

      if (dto.capacity !== undefined && dto.capacity !== current.capacity) {
        await this.applyCapacityToFutureSessions(
          tx,
          id,
          dto.capacity,
          companyId,
        );
      }

      return tx.classGroup.update({
        where: { id },
        data: {
          ...data,
          ...(change && {
            professionalId: change.professionalId,
            days: {
              deleteMany: {},
              create: change.days.map(({ weekDay, startTime }) => ({
                weekDay,
                startTime: parseTimeOfDay(startTime),
              })),
            },
          }),
          // Mantém a coluna de busca em sincronia sempre que o nome muda.
          ...(dto.name !== undefined && {
            normalizedName: dto.name ? normalizeForSearch(dto.name) : null,
          }),
          updatedAt: new Date(),
        },
        ...withDetails,
      });
    });

    return this.toResponse(classGroup);
  }

  /**
   * A mudança de vagas vale para as sessões futuras da turma (ainda não
   * iniciadas e não canceladas), que são travadas para nenhum encaixe passar no
   * meio. Nenhuma pode ficar com menos vagas do que alunos (409).
   */
  private async applyCapacityToFutureSessions(
    tx: Prisma.TransactionClient,
    classGroupId: string,
    capacity: number,
    companyId: string,
  ): Promise<void> {
    const now = new Date();
    const sessions = await tx.$queryRaw<{ id: string; startAt: Date }[]>`
      SELECT "id", "startAt" FROM "class_sessions"
      WHERE "classGroupId" = ${classGroupId} AND "startAt" > ${now}
        AND "cancelledAt" IS NULL
      ORDER BY "startAt"
      FOR UPDATE`;
    if (sessions.length === 0) {
      return;
    }

    const occupied = await tx.appointment.groupBy({
      by: ["classSessionId"],
      where: {
        classSessionId: { in: sessions.map((session) => session.id) },
        status: { not: AppointmentStatus.CANCELLED },
      },
      _count: { _all: true },
    });
    // A primeira sessão, em ordem de data, com mais alunos do que as novas vagas.
    const countOf = (sessionId: string) =>
      occupied.find((row) => row.classSessionId === sessionId)?._count._all ??
      0;
    const full = sessions.find((session) => countOf(session.id) > capacity);
    if (full) {
      const timeZone = await this.companyService.getTimeZone(companyId);
      throw new ConflictException(
        `A sessão de ${formatZonedDateTime(full.startAt, timeZone)} já tem ${countOf(full.id)} alunos: as vagas não podem ficar abaixo disso`,
      );
    }

    await tx.classSession.updateMany({
      where: { id: { in: sessions.map((session) => session.id) } },
      data: { capacity, updatedAt: now },
    });
  }

  /**
   * Exclusão definitiva (business-rules/turmas.md): só da turma inativa que
   * nunca teve aluno, ou seja, sem sessões nem recorrências. Os dias saem junto
   * (cascade). A conferência e a exclusão vão na mesma transação; se um aluno
   * entrar no meio, a chave estrangeira barra e a resposta também é 409.
   */
  async remove(id: string, companyId: string): Promise<void> {
    const classGroup = await this.findInCompany(id, companyId);
    if (classGroup.isActive) {
      throw new ConflictException("Inative a turma antes de excluí-la");
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        const [sessions, members] = await Promise.all([
          tx.classSession.count({ where: { classGroupId: id } }),
          tx.recurringAppointment.count({ where: { classGroupId: id } }),
        ]);
        if (sessions + members > 0) {
          throw new ConflictException(LINKED_CLASS_GROUP);
        }
        await tx.classGroup.delete({ where: { id } });
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new ConflictException(LINKED_CLASS_GROUP);
      }
      throw error;
    }
  }

  /**
   * Mudança de horários ou de profissional, conferida antes da transação.
   * Horário novo segue as regras do cadastro; horário que sai (ou muda de
   * início) e a troca de profissional exigem que não haja vínculo: aluno fixo
   * (recorrência ou plano na turma) nem aula marcada numa sessão futura.
   * Devolve null quando nada muda.
   */
  private async planScheduleChange(
    current: ClassGroupWithDetails,
    input: Pick<UpdateClassGroupDto, "days" | "professionalId" | "isActive">,
    companyId: string,
  ): Promise<ScheduleChange | null> {
    const currentDays = current.days.map((day) => ({
      weekDay: day.weekDay,
      startTime: formatTimeOfDay(day.startTime),
    }));
    const days = input.days ?? currentDays;
    const same = (a: ClassGroupDayDto, b: ClassGroupDayDto) =>
      a.weekDay === b.weekDay && a.startTime === b.startTime;
    const removed = currentDays.filter(
      (day) => !days.some((d) => same(d, day)),
    );
    const added = days.filter((day) => !currentDays.some((d) => same(d, day)));
    const professionalId = input.professionalId ?? current.professionalId;
    const professionalChanged = professionalId !== current.professionalId;
    if (removed.length === 0 && added.length === 0 && !professionalChanged) {
      return null;
    }

    if (professionalChanged) {
      await this.ensureProfessional(professionalId, companyId);
    }
    const duration = current.service.duration;
    const slots = this.toSlots(days, duration);
    this.ensureSlotsDoNotOverlap(slots);
    await this.ensureSlotsWithinBusinessHours(
      this.toSlots(added, duration),
      companyId,
    );
    // Turma ativa (ou sendo reativada): o profissional não pode ter outra
    // turma ativa no mesmo horário.
    if (input.isActive ?? current.isActive) {
      await this.ensureProfessionalIsFree(
        professionalId,
        professionalChanged ? slots : this.toSlots(added, duration),
        current.id,
      );
    }

    // Trocar o profissional mexe em todos os horários; senão, só nos que saem.
    const blocked = professionalChanged ? currentDays : removed;
    const timeZone = await this.companyService.getTimeZone(companyId);
    if (blocked.length > 0) {
      await this.ensureSlotsWithoutLinks(
        current.id,
        blocked,
        timeZone,
        professionalChanged,
      );
    }

    return { days, removed, professionalId, timeZone };
  }

  /**
   * Vínculos de horários da turma: alunos fixos (recorrência ativa na turma,
   * com aquele dia) e aulas marcadas nas sessões futuras daquele horário. Com
   * algum, recusa (409) dizendo o quê, para a clínica tirar os alunos antes.
   */
  private async ensureSlotsWithoutLinks(
    classGroupId: string,
    slots: ClassGroupDayDto[],
    timeZone: string,
    professionalChanged: boolean,
  ): Promise<void> {
    const now = new Date();
    const [fixed, lessons] = await Promise.all([
      this.prisma.recurringAppointment.findMany({
        where: { classGroupId, isActive: true, classLeftAt: null },
        select: {
          client: { select: { name: true } },
          days: { select: { weekDay: true, startTime: true } },
        },
      }),
      this.prisma.appointment.findMany({
        where: {
          classSession: { classGroupId, cancelledAt: null },
          startAt: { gt: now },
          status: { not: AppointmentStatus.CANCELLED },
        },
        select: { startAt: true },
      }),
    ]);

    const problems: string[] = [];
    for (const slot of slots) {
      const students = fixed.filter((recurring) =>
        recurring.days.some(
          (day) =>
            day.weekDay === slot.weekDay &&
            formatTimeOfDay(day.startTime) === slot.startTime,
        ),
      );
      const marked = lessons.filter((lesson) =>
        occursOn(lesson.startAt, timeZone, [slot]),
      ).length;
      if (students.length === 0 && marked === 0) continue;
      const parts = [
        students.length > 0 &&
          `${students.length === 1 ? "1 aluno fixo" : `${students.length} alunos fixos`} (${students.map((item) => item.client.name).join(", ")})`,
        marked > 0 &&
          (marked === 1 ? "1 aula marcada" : `${marked} aulas marcadas`),
      ].filter(Boolean);
      problems.push(
        `${WEEK_DAY_LABEL[slot.weekDay]} às ${slot.startTime}: ${parts.join(" e ")}`,
      );
    }
    if (problems.length === 0) return;

    throw new ConflictException(
      `${professionalChanged ? "Não dá para trocar o profissional" : "Não dá para remover ou mudar o horário"} com alunos na turma (${problems.join("; ")}). Tire os alunos antes, com "Sair da turma" ou "Trocar turma ou dias", e cancele as aulas marcadas.`,
    );
  }

  /**
   * Grava a mudança: as sessões futuras dos horários que saíram (já sem
   * alunos) são canceladas, para não aparecerem na agenda; com outro
   * profissional, as sessões futuras passam para ele.
   */
  private async applyScheduleChange(
    tx: Prisma.TransactionClient,
    classGroupId: string,
    { removed, professionalId, timeZone }: ScheduleChange,
  ): Promise<void> {
    const now = new Date();
    const future = await tx.classSession.findMany({
      where: { classGroupId, startAt: { gt: now }, cancelledAt: null },
      select: { id: true, startAt: true },
    });
    const gone = future
      .filter((session) => occursOn(session.startAt, timeZone, removed))
      .map((session) => session.id);
    if (gone.length > 0) {
      await tx.classSession.updateMany({
        where: { id: { in: gone } },
        data: {
          cancelledAt: now,
          cancellationNote: "Horário removido da turma",
          updatedAt: now,
        },
      });
    }
    await tx.classSession.updateMany({
      where: {
        id: { in: future.map((s) => s.id).filter((id) => !gone.includes(id)) },
        professionalId: { not: professionalId },
      },
      data: { professionalId, updatedAt: now },
    });
  }

  private async findInCompany(
    id: string,
    companyId: string,
  ): Promise<ClassGroupWithDetails> {
    const classGroup = await this.prisma.classGroup.findFirst({
      where: { id, companyId },
      ...withDetails,
    });

    if (!classGroup) {
      throw new NotFoundException("Turma não encontrada");
    }

    return classGroup;
  }

  private async ensureCanReactivate(
    classGroup: ClassGroupWithDetails,
    companyId: string,
  ): Promise<void> {
    const duration = await this.ensureServiceAcceptsClasses(
      classGroup.serviceId,
      companyId,
    );
    await this.ensureProfessional(classGroup.professionalId, companyId);

    const slots = this.toSlots(
      classGroup.days.map((day) => ({
        weekDay: day.weekDay,
        startTime: formatTimeOfDay(day.startTime),
      })),
      duration,
    );
    await this.ensureSlotsWithinBusinessHours(slots, companyId);
    await this.ensureProfessionalIsFree(
      classGroup.professionalId,
      slots,
      classGroup.id,
    );
  }

  // O serviço precisa estar ativo e aceitar turma; devolve a duração, que define o fim de cada horário.
  private async ensureServiceAcceptsClasses(
    serviceId: string,
    companyId: string,
  ): Promise<number> {
    const service = await this.serviceService.findActive(serviceId, companyId);

    if (!service.allowsClasses) {
      throw new BadRequestException(
        "O serviço não aceita atendimento em turma",
      );
    }

    return service.duration;
  }

  private async ensureProfessional(
    professionalId: string,
    companyId: string,
  ): Promise<void> {
    const professional = await this.peopleService.findOne(
      professionalId,
      companyId,
    );

    if (professional.type !== PeopleType.PROFESSIONAL) {
      throw new BadRequestException(
        "professionalId deve ser uma pessoa do tipo PROFESSIONAL",
      );
    }
  }

  private toSlots(days: ClassGroupDayDto[], duration: number): WeeklySlot[] {
    return days.map(({ weekDay, startTime }) => {
      const start = minutesOf(startTime);
      return { weekDay, start, end: start + duration };
    });
  }

  /**
   * Dois horários da mesma turma não podem se sobrepor no mesmo dia da semana
   * (podem se encostar). Ordenados por dia e início, basta comparar vizinhos.
   */
  private ensureSlotsDoNotOverlap(slots: WeeklySlot[]): void {
    const ordered = [...slots].sort(
      (a, b) => a.weekDay.localeCompare(b.weekDay) || a.start - b.start,
    );

    const overlap = ordered.find(
      (slot, index) =>
        index > 0 &&
        slot.weekDay === ordered[index - 1].weekDay &&
        slot.start < ordered[index - 1].end,
    );

    if (overlap) {
      throw new BadRequestException(
        `Há horários sobrepostos na ${WEEK_DAY_LABEL[overlap.weekDay]} na mesma turma`,
      );
    }
  }

  // A turma fixa não tem encaixe: cada horário precisa caber numa janela de atendimento.
  private async ensureSlotsWithinBusinessHours(
    slots: WeeklySlot[],
    companyId: string,
  ): Promise<void> {
    for (const slot of slots) {
      const fits =
        await this.businessHourService.isWeeklySlotWithinBusinessHours(
          companyId,
          slot.weekDay,
          slot.start,
          slot.end,
        );

      if (!fits) {
        throw new BadRequestException(
          `O horário de ${WEEK_DAY_LABEL[slot.weekDay]} às ${formatMinutes(slot.start)} está fora do funcionamento da empresa`,
        );
      }
    }
  }

  /**
   * O profissional não pode ter duas turmas ativas no mesmo horário semanal:
   * os alunos das duas cairiam no mesmo atendimento. `exceptId` ignora a
   * própria turma (na reativação).
   */
  private async ensureProfessionalIsFree(
    professionalId: string,
    slots: WeeklySlot[],
    exceptId?: string,
  ): Promise<void> {
    const others = await this.prisma.classGroup.findMany({
      where: {
        professionalId,
        isActive: true,
        ...(exceptId && { id: { not: exceptId } }),
      },
      select: {
        name: true,
        service: { select: { duration: true } },
        days: { select: { weekDay: true, startTime: true } },
      },
    });

    for (const other of others) {
      const otherSlots = this.toSlots(
        other.days.map((day) => ({
          weekDay: day.weekDay,
          startTime: formatTimeOfDay(day.startTime),
        })),
        other.service.duration,
      );

      const clash = slots.find((slot) =>
        otherSlots.some(
          (taken) =>
            taken.weekDay === slot.weekDay &&
            slot.start < taken.end &&
            taken.start < slot.end,
        ),
      );

      if (clash) {
        throw new ConflictException(
          `O profissional já tem ${other.name ? `a turma "${other.name}"` : "outra turma"} na ${WEEK_DAY_LABEL[clash.weekDay]} às ${formatMinutes(clash.start)}`,
        );
      }
    }
  }

  /**
   * Período de cadastro: dias inteiros no fuso da empresa, do início do dia
   * `from` até o fim do dia `to` (os dois incluídos).
   */
  private async createdAtFilter(
    from: Date | undefined,
    to: Date | undefined,
    companyId: string,
  ): Promise<Prisma.DateTimeFilter | undefined> {
    if (!from && !to) {
      return undefined;
    }

    const timeZone = await this.companyService.getTimeZone(companyId);
    // A data chega como meia-noite UTC do dia informado: só o calendário importa.
    const startOfDay = (date: Date, plusDays = 0) =>
      zonedToUtc(
        {
          year: date.getUTCFullYear(),
          month: date.getUTCMonth() + 1,
          day: date.getUTCDate() + plusDays,
          hours: 0,
          minutes: 0,
        },
        timeZone,
      );

    return {
      gte: from && startOfDay(from),
      lt: to && startOfDay(to, 1),
    };
  }

  private toResponse(classGroup: ClassGroupWithDetails): ClassGroupResponse {
    const { days, _count, ...rest } = classGroup;
    const { duration } = classGroup.service;

    return {
      ...rest,
      deletable:
        !classGroup.isActive &&
        _count.sessions === 0 &&
        _count.recurringAppointments === 0,
      days: days.map((day) => {
        const start = minutesOf(formatTimeOfDay(day.startTime));
        return {
          weekDay: day.weekDay,
          startTime: formatMinutes(start),
          endTime: formatMinutes((start + duration) % (24 * 60)),
        };
      }),
    };
  }
}
