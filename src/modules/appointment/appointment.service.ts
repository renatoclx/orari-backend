import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Appointment, Prisma } from "../../../generated/prisma/client";
import {
  AppointmentCancelReason,
  AppointmentSource,
  AppointmentStatus,
  PaymentStatus,
  PeopleType,
} from "../../../generated/prisma/enums";
import {
  APPOINTMENT_EVENTS,
  type AppointmentEvent,
} from "../../common/events/appointment-events";
import { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { toZonedParts } from "../../common/time/time-zone";
import { isRecordNotFound } from "../../prisma/prisma-errors";
import { PrismaService } from "../../prisma/prisma.service";
import { BusinessHourService } from "../business-hour/business-hour.service";
import { PeopleService } from "../people/people.service";
import { ServiceService } from "../service/service.service";
import {
  type ClubActor,
  type ClubCoverage,
  type ClubMember,
  ClubUsageService,
} from "../club/club-usage.service";
import { ClubCoverageQueryDto } from "./dto/club-coverage-query.dto";
import { CreateAppointmentDto } from "./dto/create-appointment.dto";
import { FindAppointmentsQueryDto } from "./dto/find-appointments-query.dto";
import { UpdateAppointmentDto } from "./dto/update-appointment.dto";

/**
 * Dados relacionados que a agenda desenha sem novas chamadas: só o necessário
 * (nada de documento nem contatos). A relação é lida pela chave, sem filtrar
 * exclusão lógica: pessoa ou serviço excluídos continuam com o nome no
 * histórico dos agendamentos antigos.
 */
const withRelations = {
  client: { select: { id: true, name: true, photoUrl: true } },
  professional: { select: { id: true, name: true, photoUrl: true } },
  service: { select: { id: true, name: true, color: true, duration: true } },
  // Origem: diz se o agendamento veio de uma recorrência e se ela é de um pacote.
  recurringAppointment: { select: { id: true, clientPlanId: true } },
  // Situação do pagamento (o avulso e a sessão de recorrência têm um; a sessão de
  // pacote não): a tela só oferece "Marcar falta" enquanto o pagamento não foi
  // recebido. O `deletedAt` deixa ignorar o excluído, como a regra da falta faz.
  payment: { select: { status: true, deletedAt: true } },
  // Pelo clube: não cobra. `releasedById` diz que foi liberado fora da regra.
  clubUsage: { select: { releasedById: true, returnedAt: true } },
  // Sessão da turma a que o agendamento pertence (ver docs/turmas.md), ou null.
  // O cancelledAt diz se a sessão inteira foi cancelada.
  classSession: {
    select: { id: true, classGroupId: true, capacity: true, cancelledAt: true },
  },
} satisfies Prisma.AppointmentInclude;

export type AppointmentWithRelations = Prisma.AppointmentGetPayload<{
  include: typeof withRelations;
}>;

// Um agendamento cancelado libera o horário do cliente e do profissional.
const BLOCKING_STATUSES = { not: AppointmentStatus.CANCELLED } as const;

// De onde se marca a falta: o que já iniciou, inclusive o já concluído (a falta
// só é anotada depois do horário). O cancelado é final e o que já é falta não
// muda de novo.
const NO_SHOW_FROM_STATUSES: AppointmentStatus[] = [
  AppointmentStatus.SCHEDULED,
  AppointmentStatus.CONFIRMED,
  AppointmentStatus.IN_PROGRESS,
  AppointmentStatus.COMPLETED,
];

// Só um atendimento que ainda não aconteceu pode ser remanejado ou cancelado
// pela recorrência.
const UPCOMING_STATUSES: AppointmentStatus[] = [
  AppointmentStatus.SCHEDULED,
  AppointmentStatus.CONFIRMED,
];

// O que foi contratado na recorrência: só o remanejamento muda data e horário.
const RECURRENCE_LOCKED_FIELDS = [
  "startAt",
  "serviceId",
  "clientId",
  "professionalId",
] as const;

// O que a sessão da turma fixa para cada aluno: só o cancelamento e a falta mudam.
const CLASS_SESSION_LOCKED_FIELDS = RECURRENCE_LOCKED_FIELDS;

// Um horário que a recorrência quer ocupar.
export interface AppointmentOccurrence {
  startAt: Date;
  endAt: Date;
  // Sessão da turma, quando a recorrência está encaixada numa (já reservada por quem chama).
  classSessionId?: string;
}

// Sessão de turma de destino de um remanejamento, já travada e com a vaga conferida.
export interface TargetClassSession {
  id: string;
  professionalId: string;
}

// Opções do remanejamento pela recorrência (ver rescheduleFromRecurrence).
export interface RescheduleOptions {
  // Sessão de plano: aceita a reposição da falta e da aula cancelada pela turma.
  allowReplacement?: boolean;
  // Remanejamento para uma sessão de turma, com o profissional dela.
  classSession?: TargetClassSession;
}

// Dados que a recorrência repete em todos os agendamentos que gera.
export interface RecurrenceAppointmentData {
  companyId: string;
  recurringAppointmentId: string;
  clientId: string;
  professionalId: string;
  serviceId: string;
}

// Aceita tanto o PrismaService quanto o cliente de uma transação em andamento
// (tx dentro de $transaction tem outro tipo no Prisma). Necessário porque
// createFromRecurrence/cancelFutureFromRecurrence rodam dentro da transação
// aberta pelo RecurringAppointmentService, e precisam gravar com o mesmo `tx`
// — nunca com o `this.prisma` direto, ou ficariam fora da transação.
// Pick previne re repetir dados manualmente
type PrismaClientLike = Pick<PrismaService, "appointment">;

// Agendamentos dos alunos numa sessão de turma (ver createManyInClassSession).
// O cliente vem à parte, numa lista: o resto é o mesmo para todos.
export interface ClassSessionAppointmentData {
  companyId: string;
  classSessionId: string;
  professionalId: string;
  serviceId: string;
  startAt: Date;
  endAt: Date;
  overBooking: boolean;
  note?: string;
}

// Campos que o job de cobrança precisa para gerar o pagamento de um agendamento
// avulso concluído.
const completedStandaloneSelect = {
  id: true,
  companyId: true,
  startAt: true,
  service: { select: { price: true } },
  company: { select: { timezone: true } },
} satisfies Prisma.AppointmentSelect;

export type CompletedStandaloneAppointment = Prisma.AppointmentGetPayload<{
  select: typeof completedStandaloneSelect;
}>;

/**
 * Agendamentos pertencem à empresa do usuário autenticado; os de outras empresas
 * se comportam como inexistentes (404).
 *
 * Não existe exclusão (ver docs/domain/agenda.md): o ciclo de vida é controlado pelo status,
 * e cancelar é mudar o status para CANCELLED.
 *
 * createFromRecurrence e cancelFutureFromRecurrence existem para serem
 * chamados pelo RecurringAppointmentService (nunca por um controller): é aqui
 * que ficam as regras de conflito de horário e janela de atendimento, e a
 * recorrência as reaproveita em vez de duplicá-las.
 */
@Injectable()
export class AppointmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly peopleService: PeopleService,
    private readonly serviceService: ServiceService,
    private readonly businessHourService: BusinessHourService,
    private readonly events: EventEmitter2,
    private readonly clubUsageService: ClubUsageService,
  ) {}

  /** Anuncia o que a clínica fez (ver common/events/appointment-events.ts). */
  private announce(
    event: (typeof APPOINTMENT_EVENTS)[
      | "created"
      | "rescheduled"
      | "cancelled"
      | "createdByClient"
      | "cancelledByClient"],
    { id, companyId }: { id: string; companyId: string },
  ): void {
    const payload: AppointmentEvent = { appointmentId: id, companyId };
    this.events.emit(event, payload);
  }

  // Ordem das checagens: primeiro as baratas e sem banco (data no futuro),
  // depois as que dependem de outras entidades, e por último as que batem
  // contra a agenda (janela de atendimento, depois conflito de horário) — a
  // mais cara é a última, para não gastar uma consulta de conflito num
  // agendamento que já ia falhar por outro motivo.
  /**
   * `source`: onde o agendamento foi feito (a tela da clínica ou o portal do
   * cliente). A conferência de horário livre e a gravação acontecem com o
   * profissional travado: duas marcações simultâneas no mesmo horário não
   * passam juntas (a segunda espera e é recusada pelo conflito).
   */
  async create(
    dto: CreateAppointmentDto,
    companyId: string,
    source: AppointmentSource = AppointmentSource.CLINIC,
    user?: ClubActor,
  ): Promise<AppointmentWithRelations> {
    const { club, ...fields } = dto;
    this.ensureIsNotInThePast(dto.startAt);
    await this.ensureParticipants(dto.clientId, dto.professionalId, companyId);

    const endAt = await this.resolveEndAt(
      dto.serviceId,
      dto.startAt,
      companyId,
    );
    const overBooking = await this.resolveOverBooking(
      companyId,
      dto.professionalId,
      dto.startAt,
      endAt,
      dto.overBooking,
    );
    const created = await this.prisma.$transaction(async (tx) => {
      // Trava a agenda do profissional e do cliente até o fim da transação.
      await this.lockAgenda(tx, {
        professionalIds: [dto.professionalId],
        clientIds: [dto.clientId],
      });
      // Autorizado (encaixe), o avulso pode dividir o horário com uma turma.
      await this.ensureSlotIsFree(
        tx,
        { ...dto, endAt, overClassSession: dto.overBooking === true },
        companyId,
      );

      const { id } = await tx.appointment.create({
        // O valor gravado é o calculado, e não o que veio no payload.
        data: { ...fields, endAt, companyId, overBooking, source },
      });
      // Junto com o agendamento: sem crédito, nada é gravado.
      await this.clubUsageService.apply(
        tx,
        { ...fields, id, companyId },
        club,
        user,
      );
      return tx.appointment.findUniqueOrThrow({
        where: { id },
        include: withRelations,
      });
    });
    // Depois de gravado: o da clínica vira mensagem para o cliente; o que o
    // cliente marca pelo app avisa a equipe (não há mensagem para ele).
    this.announce(
      source === AppointmentSource.CLINIC
        ? APPOINTMENT_EVENTS.created
        : APPOINTMENT_EVENTS.createdByClient,
      created,
    );
    return created;
  }

  clubMember(clientId: string, companyId: string): Promise<ClubMember | null> {
    return this.clubUsageService.member(this.prisma, clientId, companyId);
  }

  clubCoverage(
    query: ClubCoverageQueryDto,
    companyId: string,
  ): Promise<ClubCoverage | null> {
    return this.clubUsageService.coverage(this.prisma, {
      ...query,
      companyId,
    });
  }

  async findAll(
    {
      page,
      limit,
      status,
      professionalId,
      clientId,
      recurringAppointmentId,
      order,
      from,
      to,
    }: FindAppointmentsQueryDto,
    companyId: string,
  ): Promise<PaginatedResult<AppointmentWithRelations>> {
    const where: Prisma.AppointmentWhereInput = {
      companyId,
      status,
      professionalId,
      clientId,
      recurringAppointmentId,
      startAt: from || to ? { gte: from, lt: to } : undefined,
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.appointment.findMany({
        where,
        include: withRelations,
        // A agenda é lida em ordem cronológica, e não por data de cadastro; o
        // histórico pode pedir a inversa (desc). O id desempata horários iguais,
        // na mesma direção: sem ele, a ordem entre eles pode mudar de uma página
        // para a outra e repetir ou perder agendamentos.
        orderBy: [{ startAt: order ?? "asc" }, { id: order ?? "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.appointment.count({ where }),
    ]);

    return { items, total, page, limit };
  }

  /**
   * Detalhe devolvido pela API, com cliente, profissional e serviço. As
   * validações internas de outros módulos usam o findOne, sem esses JOINs,
   * a não ser que precisem da origem (ex.: o pagamento, para saber se é pacote).
   */
  async findDetail(
    id: string,
    companyId: string,
  ): Promise<AppointmentWithRelations> {
    const appointment = await this.prisma.appointment.findFirst({
      where: { id, companyId },
      include: withRelations,
    });

    if (!appointment) {
      throw new NotFoundException("Agendamento não encontrado");
    }

    return appointment;
  }

  async findOne(id: string, companyId: string): Promise<Appointment> {
    const appointment = await this.prisma.appointment.findFirst({
      where: { id, companyId },
    });

    if (!appointment) {
      throw new NotFoundException("Agendamento não encontrado");
    }

    return appointment;
  }

  /**
   * `actor`: quem pediu a mudança. A da clínica é anunciada (mudou a data ou
   * cancelou) e vira mensagem para o cliente; o cancelamento do cliente pelo
   * app avisa a equipe.
   */
  async update(
    id: string,
    dto: UpdateAppointmentDto,
    companyId: string,
    actor: "clinic" | "client" = "clinic",
    user?: ClubActor,
  ): Promise<AppointmentWithRelations> {
    const appointment = await this.findOne(id, companyId);
    const updated = await this.applyUpdate(appointment, dto, companyId, user);

    if (actor === "clinic") {
      if (
        updated.status === AppointmentStatus.CANCELLED &&
        appointment.status !== AppointmentStatus.CANCELLED
      ) {
        this.announce(APPOINTMENT_EVENTS.cancelled, updated);
      } else if (updated.startAt.getTime() !== appointment.startAt.getTime()) {
        this.announce(APPOINTMENT_EVENTS.rescheduled, updated);
      }
    } else if (
      updated.status === AppointmentStatus.CANCELLED &&
      appointment.status !== AppointmentStatus.CANCELLED
    ) {
      this.announce(APPOINTMENT_EVENTS.cancelledByClient, updated);
    }
    return updated;
  }

  private async applyUpdate(
    appointment: Appointment,
    { club, ...dto }: UpdateAppointmentDto,
    companyId: string,
    user?: ClubActor,
  ): Promise<AppointmentWithRelations> {
    const { id } = appointment;
    if (club) this.ensureCanChooseClub(appointment);

    // Estados finais (cancelado e falta) não mudam de status.
    this.ensureNotReopened(appointment, dto);

    // Marcar a falta passa pela regra própria, e não pelo bloqueio por
    // pagamento: o atendimento concluído sem pagamento recebido pode virar falta
    // (a falta não cobra; o pagamento pendente é cancelado abaixo).
    const marksNoShow =
      dto.status === AppointmentStatus.NO_SHOW &&
      appointment.status !== AppointmentStatus.NO_SHOW;
    if (marksNoShow) {
      await this.ensureCanBeMarkedNoShow(appointment, dto);
    } else {
      await this.ensureNotLockedByPayment(appointment);
    }

    if (appointment.recurringAppointmentId) {
      this.ensureRecurrenceTermsUnchanged(dto);
    }
    if (appointment.classSessionId) {
      this.ensureClassSessionTermsUnchanged(dto);
    }

    // A transição para CANCELLED olha o estado atual, antes de qualquer outra
    // mudança do mesmo PATCH (ex.: um novo startAt não "desfaz" o início).
    const cancels = dto.status === AppointmentStatus.CANCELLED;
    if (cancels) {
      this.ensureCanBeCancelled(appointment);
    }

    // Estado final do agendamento, considerando o que veio no PATCH.
    const clientId = dto.clientId ?? appointment.clientId;
    const professionalId = dto.professionalId ?? appointment.professionalId;
    const serviceId = dto.serviceId ?? appointment.serviceId;
    const startAt = dto.startAt ?? appointment.startAt;
    const status = dto.status ?? appointment.status;

    // Só remarcar exige data futura: editar status ou observação de um
    // agendamento que já passou continua permitido.
    if (dto.startAt) {
      this.ensureIsNotInThePast(dto.startAt);
    }

    if (dto.clientId || dto.professionalId) {
      await this.ensureParticipants(clientId, professionalId, companyId);
    }

    // O fim depende do serviço e do início; só recalcula quando um deles muda.
    const endAt =
      dto.serviceId || dto.startAt
        ? await this.resolveEndAt(serviceId, startAt, companyId)
        : appointment.endAt;

    // O encaixe só é reavaliado quando o horário ou o serviço mudam; fora disso,
    // o valor gravado se mantém (o overBooking do payload sozinho não muda nada).
    let overBooking = appointment.overBooking;

    // Um agendamento cancelado não disputa horário nem precisa caber na janela
    // de atendimento; os demais, sim. Marcar a falta só muda o status: o horário
    // (já passado) não é reavaliado.
    const checksSlot = status !== AppointmentStatus.CANCELLED && !marksNoShow;
    let overClassSession = appointment.overBooking;
    if (checksSlot) {
      if (dto.serviceId || dto.startAt) {
        overBooking = await this.resolveOverBooking(
          companyId,
          professionalId,
          startAt,
          endAt,
          dto.overBooking,
          id,
        );
      }

      // Remarcado, vale a autorização do pedido; senão, a do encaixe gravado.
      overClassSession =
        dto.serviceId || dto.startAt
          ? dto.overBooking === true
          : appointment.overBooking;
    }

    const data = { ...dto, endAt, overBooking, updatedAt: new Date() };

    // Cancelar e marcar a falta não cobram: o pagamento pendente é cancelado na
    // mesma transação.
    if (!cancels && !marksNoShow) {
      // A conferência do horário e a gravação rodam juntas, com a agenda
      // travada: duas edições ao mesmo tempo não ocupam o mesmo horário.
      return this.prisma.$transaction(async (tx) => {
        if (checksSlot) {
          await this.lockAgenda(tx, {
            professionalIds: [professionalId],
            clientIds: [clientId],
          });
          // Na turma, os colegas da mesma sessão não conflitam com o profissional.
          await this.ensureSlotIsFree(
            tx,
            {
              clientId,
              professionalId,
              startAt,
              endAt,
              classSessionId: appointment.classSessionId,
              overClassSession,
            },
            companyId,
            id,
          );
        }
        const saved = await tx.appointment.update({
          where: { id },
          data,
          include: withRelations,
        });
        // Só o avulso usa créditos; o que mudou decide a cobertura de novo.
        const sameClient = clientId === appointment.clientId;
        const reviews =
          club !== undefined ||
          !sameClient ||
          serviceId !== appointment.serviceId ||
          startAt.getTime() !== appointment.startAt.getTime();
        if (
          !reviews ||
          appointment.recurringAppointmentId ||
          appointment.classSessionId
        ) {
          return saved;
        }
        await this.clubUsageService.reapply(tx, saved, {
          choice: club,
          actor: user,
          sameClient,
        });
        return tx.appointment.findUniqueOrThrow({
          where: { id },
          include: withRelations,
        });
      });
    }

    /*
     * Cancelar ou marcar a falta cancela junto o pagamento ainda PENDING do
     * agendamento (o PAID não muda: não há reembolso), na mesma transação.
     * Exceção à regra de que só o módulo dono grava a tabela: o
     * AppointmentService não pode usar o PaymentService, que já depende dele
     * (dependência circular). É o mesmo recurso usado no cadastro completo de
     * pessoas.
     */
    return this.prisma.$transaction(async (tx) => {
      // O status lido no início vai no filtro: se o job de status (ou outra
      // requisição) mudou o agendamento nesse intervalo, nada é cancelado. Sem
      // isso, um atendimento que acabou de começar seria cancelado. Na falta o
      // filtro é a lista de onde ela vale (o job pode concluir o atendimento
      // nesse intervalo e a falta continua válida; um cancelado não é reaberto).
      let cancelled: AppointmentWithRelations;
      try {
        cancelled = await tx.appointment.update({
          where: {
            id,
            status: marksNoShow
              ? { in: NO_SHOW_FROM_STATUSES }
              : appointment.status,
          },
          data,
          include: withRelations,
        });
      } catch (error) {
        throw isRecordNotFound(error)
          ? new ConflictException(
              "O agendamento mudou de situação; confira e tente novamente",
            )
          : error;
      }
      await tx.payment.updateMany({
        where: {
          appointmentId: id,
          status: PaymentStatus.PENDING,
          deletedAt: null,
        },
        data: { status: PaymentStatus.CANCELLED, updatedAt: new Date() },
      });

      return cancelled;
    });
  }

  /**
   * Remaneja um agendamento de recorrência para outro dia e horário, dentro da
   * transação de quem chama. É o mesmo registro: o pagamento continua ligado a
   * ele. Valem as regras de qualquer remarcação: data futura, janela de
   * atendimento e agenda livre para cliente e profissional.
   *
   * Com `classSession`, o agendamento vai para essa sessão de turma (já
   * travada, com a vaga conferida por quem chama) e passa a ser com o
   * profissional dela. Sem ela, vira atendimento individual.
   */
  async rescheduleFromRecurrence(
    db: Prisma.TransactionClient,
    appointment: Appointment,
    startAt: Date,
    { allowReplacement = false, classSession }: RescheduleOptions = {},
  ): Promise<Appointment> {
    /*
     * Reposição de pacote: a sessão em que o cliente não compareceu (NO_SHOW),
     * ou que a clínica cancelou pela turma (sessão cancelada ou saída da
     * turma), ganha uma nova data e volta a SCHEDULED. Só quem chama autoriza
     * (sessões de pacote); nos demais casos o remanejamento é só antes de
     * iniciar. A aula que o próprio cliente cancelou não é reposta.
     */
    const isReplacement = allowReplacement && this.isReplaceable(appointment);
    if (!isReplacement) {
      this.ensureIsUpcoming(appointment, "remanejado");
    }
    this.ensureIsNotInThePast(startAt);

    const { companyId, clientId } = appointment;
    const professionalId =
      classSession?.professionalId ?? appointment.professionalId;
    const endAt = await this.resolveEndAt(
      appointment.serviceId,
      startAt,
      companyId,
    );
    await this.businessHourService.ensureWithinBusinessHours(
      companyId,
      startAt,
      endAt,
    );
    // Quem reserva vaga de turma trava a agenda antes (ver lockAgenda); aqui as
    // mesmas chaves são retomadas, sem custo.
    await this.lockAgenda(db, {
      professionalIds: [professionalId],
      clientIds: [clientId],
    });
    // Na sessão de destino, os colegas dela não conflitam com o profissional.
    await this.ensureSlotIsFree(
      db,
      {
        clientId,
        professionalId,
        startAt,
        endAt,
        classSessionId: classSession?.id,
      },
      companyId,
      appointment.id,
    );

    return db.appointment.update({
      where: { id: appointment.id },
      data: {
        startAt,
        endAt,
        professionalId,
        // Sem sessão de destino, a aula de turma remanejada sai da turma: vira
        // atendimento individual no novo horário e libera a vaga (ver docs/turmas.md).
        classSessionId: classSession?.id ?? null,
        // Sem status no data, o Prisma mantém o atual (o remanejamento comum não o muda).
        status: isReplacement ? AppointmentStatus.SCHEDULED : undefined,
        cancelReason: isReplacement ? null : undefined,
        updatedAt: new Date(),
      },
    });
  }

  /**
   * Cancela os agendamentos de uma sessão de turma cancelada pela clínica,
   * dentro da transação de quem chama (o ClassSessionService, com a sessão
   * travada). Só os que ainda não aconteceram; o motivo permite a reposição das
   * sessões de plano. Devolve quantos foram cancelados.
   */
  async cancelForClassSession(
    db: PrismaClientLike,
    classSessionId: string,
  ): Promise<number> {
    const { count } = await db.appointment.updateMany({
      where: { classSessionId, status: { in: UPCOMING_STATUSES } },
      data: {
        status: AppointmentStatus.CANCELLED,
        cancelReason: AppointmentCancelReason.CLASS_SESSION_CANCELLED,
        updatedAt: new Date(),
      },
    });

    return count;
  }

  /**
   * Saída da turma: cancela as aulas futuras da recorrência nas sessões da
   * turma, dentro da transação de quem chama. As aulas remanejadas para um
   * horário individual ou para outra turma continuam. O motivo permite a
   * reposição das sessões de plano.
   */
  async cancelFutureFromClassGroup(
    db: PrismaClientLike,
    recurringAppointmentId: string,
    classGroupId: string,
    from: Date,
  ): Promise<number> {
    const { count } = await db.appointment.updateMany({
      where: {
        recurringAppointmentId,
        status: { in: UPCOMING_STATUSES },
        startAt: { gte: from },
        classSession: { classGroupId },
      },
      data: {
        status: AppointmentStatus.CANCELLED,
        cancelReason: AppointmentCancelReason.CLASS_LEFT,
        updatedAt: new Date(),
      },
    });

    return count;
  }

  // Sessão de plano que pode ser reposta: a falta e a aula cancelada pela clínica (turma).
  private isReplaceable({ status, cancelReason }: Appointment): boolean {
    return (
      status === AppointmentStatus.NO_SHOW ||
      (status === AppointmentStatus.CANCELLED && Boolean(cancelReason))
    );
  }

  /**
   * Cancela um agendamento de recorrência dentro da transação de quem chama,
   * que também cancela o pagamento dele. O horário volta a ficar livre.
   */
  async cancelFromRecurrence(
    db: PrismaClientLike,
    appointment: Appointment,
  ): Promise<Appointment> {
    // A mesma regra do cancelamento do avulso: só antes de iniciar.
    this.ensureCanBeCancelled(appointment);

    return db.appointment.update({
      where: { id: appointment.id },
      data: { status: AppointmentStatus.CANCELLED, updatedAt: new Date() },
    });
  }

  /**
   * Pelo PATCH comum, um agendamento de recorrência não muda data, serviço nem
   * participantes, e não é cancelado: remanejar e cancelar passam pela
   * recorrência, que também cuida do pagamento.
   */
  private ensureRecurrenceTermsUnchanged(dto: UpdateAppointmentDto) {
    const locked = RECURRENCE_LOCKED_FIELDS.filter(
      (field) => dto[field] !== undefined,
    );

    if (locked.length > 0) {
      throw new BadRequestException(
        `Agendamento de recorrência não aceita ${locked.join(", ")}: ` +
          "para mudar data e horário, use o remanejamento da recorrência",
      );
    }

    if (dto.status === AppointmentStatus.CANCELLED) {
      throw new BadRequestException(
        "Agendamento de recorrência é cancelado pelo cancelamento da recorrência",
      );
    }
  }

  // Horário, serviço, cliente e profissional são os da sessão: o aluno sai cancelando o agendamento.
  private ensureClassSessionTermsUnchanged(dto: UpdateAppointmentDto) {
    const locked = CLASS_SESSION_LOCKED_FIELDS.filter(
      (field) => dto[field] !== undefined,
    );

    if (locked.length > 0) {
      throw new BadRequestException(
        `Agendamento de turma não aceita ${locked.join(", ")}: ` +
          "o horário, o serviço e o profissional são os da sessão",
      );
    }
  }

  /**
   * Agendamento concluído com pagamento não sofre mais nenhuma alteração: o
   * pagamento (valor, vencimento, baixa) foi gerado a partir dele, e mudar
   * serviço, cliente, horário ou status o deixaria divergente. Conta o
   * pagamento pendente ou pago; cancelado ou excluído libera a edição. Só
   * consulta quando o agendamento está concluído, para não pesar nos demais.
   */
  private async ensureNotLockedByPayment({ id, status }: Appointment) {
    if (status !== AppointmentStatus.COMPLETED) {
      return;
    }

    const charges = await this.prisma.payment.count({
      where: {
        appointmentId: id,
        deletedAt: null,
        status: { in: [PaymentStatus.PENDING, PaymentStatus.PAID] },
      },
    });
    if (charges > 0) {
      throw new BadRequestException(
        "Agendamento concluído com pagamento não pode ser alterado",
      );
    }
  }

  /**
   * Cancelado e falta são estados finais. O cancelamento também cancelou o
   * pagamento pendente, e reabrir o agendamento deixaria a cobrança sem
   * atendimento; a falta fez o mesmo (a falta não cobra) e não se desfaz. Para
   * marcar de novo, cria-se outro agendamento (a sessão de pacote tem a reposição,
   * que é outro caminho). Repetir o mesmo status não é reabrir: CANCELLED cai na
   * regra do cancelamento ("já está cancelado").
   */
  private ensureNotReopened(
    { status }: Appointment,
    dto: UpdateAppointmentDto,
  ) {
    const refusal: Partial<Record<AppointmentStatus, string>> = {
      [AppointmentStatus.CANCELLED]:
        "Agendamento cancelado não pode mudar de status",
      [AppointmentStatus.NO_SHOW]:
        "Agendamento em que o cliente não compareceu não pode mudar de status",
    };
    const message = refusal[status];
    if (
      message &&
      dto.status !== undefined &&
      dto.status !== status &&
      // Pedir o cancelamento tem a mensagem própria, na regra do cancelamento.
      dto.status !== AppointmentStatus.CANCELLED
    ) {
      throw new BadRequestException(message);
    }
  }

  // Recorrência, pacote e turma não usam créditos do clube.
  private ensureCanChooseClub({
    status,
    recurringAppointmentId,
    classSessionId,
  }: Appointment) {
    if (recurringAppointmentId || classSessionId) {
      throw new BadRequestException(
        "O clube vale só para agendamentos avulsos, fora de recorrência, pacote e turma",
      );
    }
    if (!UPCOMING_STATUSES.includes(status)) {
      throw new BadRequestException(
        "Só se muda o clube de um atendimento que ainda não iniciou",
      );
    }
  }

  /**
   * Regras de marcar a falta (o cliente não compareceu):
   * - só o status (e a observação) mudam: a falta fecha o atendimento;
   * - só se marca o que já iniciou. Vale o horário, e não só o status, porque o
   *   job de status roda a cada 5 minutos;
   * - com pagamento já recebido não se marca: não há reembolso. O pagamento
   *   pendente, ao contrário, é cancelado junto (a falta não cobra).
   */
  private async ensureCanBeMarkedNoShow(
    { id, status, startAt }: Appointment,
    dto: UpdateAppointmentDto,
  ) {
    if (dto.clientId || dto.professionalId || dto.serviceId || dto.startAt) {
      throw new BadRequestException(
        "Para marcar a falta, informe só o status (e, se quiser, a observação)",
      );
    }

    const started =
      status === AppointmentStatus.IN_PROGRESS ||
      status === AppointmentStatus.COMPLETED ||
      startAt <= new Date();
    if (!started) {
      throw new BadRequestException(
        "Só se marca falta de atendimento que já iniciou",
      );
    }

    const received = await this.prisma.payment.count({
      where: { appointmentId: id, deletedAt: null, status: PaymentStatus.PAID },
    });
    if (received > 0) {
      throw new BadRequestException(
        "Agendamento com pagamento recebido não pode ser marcado como falta",
      );
    }
  }

  /**
   * Só se cancela o que ainda não começou: status SCHEDULED ou CONFIRMED e
   * início no futuro. O horário é conferido além do status porque o job de
   * status roda a cada 5 minutos: um agendamento que já começou pode ainda
   * estar SCHEDULED ou CONFIRMED. Cancelar de novo também é recusado.
   */
  private ensureCanBeCancelled({ status, startAt }: Appointment) {
    const refusal: Partial<Record<AppointmentStatus, string>> = {
      [AppointmentStatus.CANCELLED]: "O agendamento já está cancelado",
      [AppointmentStatus.COMPLETED]:
        "Agendamento concluído não pode ser cancelado",
      [AppointmentStatus.NO_SHOW]:
        "Agendamento em que o cliente não compareceu não pode ser cancelado",
    };
    const message = refusal[status];
    if (message) {
      throw new BadRequestException(message);
    }

    if (status === AppointmentStatus.IN_PROGRESS || startAt <= new Date()) {
      throw new BadRequestException(
        "Agendamento que já iniciou não pode ser cancelado",
      );
    }
  }

  /**
   * Só se remaneja o que ainda não começou: status SCHEDULED ou CONFIRMED e
   * início no futuro. O horário é conferido além do status porque o job de
   * status roda a cada 5 minutos (mesma razão do cancelamento).
   */
  private ensureIsUpcoming({ status, startAt }: Appointment, action: string) {
    if (!UPCOMING_STATUSES.includes(status)) {
      throw new BadRequestException(
        `Agendamento com status ${status} não pode ser ${action}`,
      );
    }

    if (startAt <= new Date()) {
      throw new BadRequestException(
        `Agendamento que já iniciou não pode ser ${action}`,
      );
    }
  }

  /**
   * Encaixe: um agendamento avulso pode ficar fora do horário de funcionamento
   * (inclusive em dia fechado) ou dividir o horário com uma turma do
   * profissional, se o pedido autorizar com overBooking. Sem a autorização, o
   * horário fora é recusado, para um erro de digitação não virar encaixe sem
   * ninguém perceber (e o horário da turma continua conflitando). Devolve o
   * valor real a gravar: true quando o horário está fora do funcionamento ou
   * cai sobre uma sessão de turma do profissional; false quando está dentro e
   * livre, mesmo que a autorização tenha vindo.
   *
   * Recorrência e plano não passam por aqui: continuam exigindo a janela.
   */
  private async resolveOverBooking(
    companyId: string,
    professionalId: string,
    startAt: Date,
    endAt: Date,
    authorized: boolean | undefined,
    ignoreId?: string,
  ): Promise<boolean> {
    const within = await this.businessHourService.isWithinBusinessHours(
      companyId,
      startAt,
      endAt,
    );
    if (within) {
      return authorized === true
        ? this.overlapsClassSession(
            companyId,
            professionalId,
            startAt,
            endAt,
            ignoreId,
          )
        : false;
    }

    if (!authorized) {
      // Bloqueado na agenda ou fora das janelas: o encaixe vale para os dois.
      const blocked = await this.businessHourService.isBlocked(
        companyId,
        startAt,
        endAt,
      );
      throw new BadRequestException(
        `${blocked ? "O horário está bloqueado na agenda" : "O horário está fora do funcionamento da empresa"}. Para agendar mesmo assim, envie overBooking: true (encaixe)`,
      );
    }

    return true;
  }

  // O profissional tem, nesse intervalo, alunos de uma sessão de turma (não cancelados).
  private async overlapsClassSession(
    companyId: string,
    professionalId: string,
    startAt: Date,
    endAt: Date,
    ignoreId?: string,
  ): Promise<boolean> {
    const count = await this.prisma.appointment.count({
      where: {
        companyId,
        professionalId,
        status: BLOCKING_STATUSES,
        classSessionId: { not: null },
        id: ignoreId ? { not: ignoreId } : undefined,
        startAt: { lt: endAt },
        endAt: { gt: startAt },
      },
    });
    return count > 0;
  }

  // Agendar exige horário futuro; a recorrência também nunca gera ocorrências passadas.
  private ensureIsNotInThePast(startAt: Date) {
    if (startAt <= new Date()) {
      throw new BadRequestException(
        "startAt deve ser uma data e hora no futuro",
      );
    }
  }

  // Cliente e profissional precisam ser pessoas da empresa, com o tipo correspondente.
  private async ensureParticipants(
    clientId: string,
    professionalId: string,
    companyId: string,
  ) {
    const client = await this.peopleService.findOne(clientId, companyId);
    if (client.type !== PeopleType.CLIENT) {
      throw new BadRequestException(
        "clientId deve ser uma pessoa do tipo CLIENT",
      );
    }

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

  // O fim do atendimento é sempre o início mais a duração cadastrada no serviço.
  private async resolveEndAt(
    serviceId: string,
    startAt: Date,
    companyId: string,
  ): Promise<Date> {
    const service = await this.serviceService.findActive(serviceId, companyId);

    return new Date(startAt.getTime() + service.duration * 60_000);
  }

  /**
   * Trava a agenda dos profissionais e clientes até o fim da transação
   * (`pg_advisory_xact_lock`), para que a conferência de horário livre e a
   * gravação não sejam intercaladas por outra marcação (ver
   * docs/technical-debt.md, "Agenda sem trava").
   *
   * Regras para não haver deadlock:
   * - as chaves de uma chamada são travadas sempre na mesma ordem (ordenadas);
   * - a agenda é travada antes de qualquer linha (ex.: o FOR UPDATE da sessão
   *   de turma), por isso quem reserva vaga chama esta função primeiro;
   * - chamar de novo com chaves já travadas na transação não espera (a trava é
   *   da própria sessão).
   */
  async lockAgenda(
    tx: Prisma.TransactionClient,
    {
      professionalIds = [],
      clientIds = [],
    }: { professionalIds?: string[]; clientIds?: string[] },
  ): Promise<void> {
    // O prefixo do profissional é o mesmo da trava antiga da criação avulsa.
    const keys = [
      ...new Set([
        ...professionalIds.map((id) => `appointment:${id}`),
        ...clientIds.map((id) => `appointment-client:${id}`),
      ]),
    ].sort();
    for (const key of keys) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    }
  }

  /**
   * Recusa sobreposição de horário do mesmo profissional ou do mesmo cliente.
   *
   * Dois intervalos se sobrepõem quando um começa antes de o outro terminar e
   * termina depois de o outro começar; os limites que apenas se encostam
   * (fim == início) são permitidos. Agendamentos cancelados são ignorados, e na
   * edição o próprio agendamento é excluído da checagem.
   *
   * Turma: com `classSessionId`, os agendamentos da mesma sessão não conflitam
   * com o profissional (são os colegas da turma); com qualquer outro
   * compromisso dele, sim. Para o cliente, a regra não muda.
   */
  private async ensureSlotIsFree(
    db: PrismaClientLike,
    {
      clientId,
      professionalId,
      startAt,
      endAt,
      classSessionId,
      overClassSession,
    }: {
      clientId: string;
      professionalId: string;
      startAt: Date;
      endAt: Date;
      classSessionId?: string | null;
      overClassSession?: boolean;
    },
    companyId: string,
    ignoreId?: string, // recebe o id de um agendamento, onde ele ignora o id na consulta
  ) {
    const conflict = await this.findSlotConflict(
      db,
      {
        clientId,
        professionalId,
        startAt,
        endAt,
        classSessionId,
        overClassSession,
      },
      companyId,
      ignoreId,
    );
    if (conflict) {
      throw new ConflictException(conflict);
    }
  }

  // A mesma conferência do ensureSlotIsFree, devolvendo o motivo (ou null) em vez de lançar.
  private async findSlotConflict(
    db: PrismaClientLike,
    {
      clientId,
      professionalId,
      startAt,
      endAt,
      classSessionId,
      overClassSession,
    }: {
      clientId: string;
      professionalId: string;
      startAt: Date;
      endAt: Date;
      classSessionId?: string | null;
      overClassSession?: boolean;
    },
    companyId: string,
    ignoreId?: string,
  ): Promise<string | null> {
    // O "diferente" do SQL não casa com NULL: o agendamento sem sessão entra à parte.
    let professionalBusy: Prisma.AppointmentWhereInput = { professionalId };
    if (classSessionId) {
      // Aluno de turma: os colegas da sessão não contam, nem o avulso do
      // profissional que é encaixe (dividindo o horário com a turma).
      professionalBusy = {
        professionalId,
        OR: [
          { classSessionId: null },
          { classSessionId: { not: classSessionId } },
        ],
        NOT: { classSessionId: null, overBooking: true },
      };
    } else if (overClassSession) {
      // Avulso autorizado (encaixe): as sessões de turma não contam; os outros
      // avulsos, sim.
      professionalBusy = { professionalId, classSessionId: null };
    }

    const conflict = await db.appointment.findFirst({
      where: {
        companyId,
        status: BLOCKING_STATUSES,
        id: ignoreId ? { not: ignoreId } : undefined,
        startAt: { lt: endAt },
        endAt: { gt: startAt },
        OR: [professionalBusy, { clientId }],
      },
      select: { professionalId: true, classSessionId: true, overBooking: true },
    });
    if (!conflict) {
      return null;
    }

    // Quem está ocupado: o profissional só quando o agendamento achado conta
    // para ele pela mesma regra da consulta (o aluno já na mesma sessão bate
    // pelo cliente, não pelo profissional). Valendo para os dois, fica o profissional.
    const busyProfessional =
      conflict.professionalId === professionalId &&
      this.countsForProfessional(conflict, {
        classSessionId,
        overClassSession,
      });
    const who = busyProfessional ? "profissional" : "cliente";
    return `O ${who} já possui um agendamento neste horário`;
  }

  // A regra do professionalBusy (findSlotConflict) aplicada a um agendamento já lido.
  private countsForProfessional(
    other: { classSessionId: string | null; overBooking: boolean },
    {
      classSessionId,
      overClassSession,
    }: { classSessionId?: string | null; overClassSession?: boolean },
  ): boolean {
    if (classSessionId) {
      // Colegas da mesma sessão e o avulso em encaixe não contam.
      return (
        other.classSessionId !== classSessionId &&
        !(other.classSessionId === null && other.overBooking)
      );
    }
    if (overClassSession) {
      // O encaixe divide o horário com as turmas: só os avulsos contam.
      return other.classSessionId === null;
    }
    return true;
  }

  /**
   * Cria os agendamentos de uma recorrência dentro da transação informada.
   *
   * Cada ocorrência passa pelas mesmas regras de um agendamento avulso: precisa
   * caber na janela de atendimento e não pode conflitar com a agenda do cliente
   * nem do profissional. Como tudo roda na mesma transação, um conflito em
   * qualquer data desfaz a operação inteira — a recorrência não é criada pela
   * metade.
   */
  async createFromRecurrence(
    db: Prisma.TransactionClient,
    data: RecurrenceAppointmentData,
    occurrences: AppointmentOccurrence[],
    timeZone: string,
    note?: string | null,
  ): Promise<Pick<Appointment, "id" | "startAt">[]> {
    // Uma trava para a recorrência inteira (o mesmo profissional e cliente).
    await this.lockAgenda(db, {
      professionalIds: [data.professionalId],
      clientIds: [data.clientId],
    });
    for (const { startAt, endAt, classSessionId } of occurrences) {
      try {
        await this.businessHourService.ensureWithinBusinessHours(
          data.companyId,
          startAt,
          endAt,
        );
        // Na turma, os colegas da mesma sessão não conflitam com o profissional.
        await this.ensureSlotIsFree(
          db,
          { ...data, startAt, endAt, classSessionId }, // Pega tudo que existe em data e adiciona o horário
          data.companyId,
        );
      } catch (error) {
        throw this.withOccurrence(error, startAt, timeZone);
      }
    }

    // Devolve id e início de cada agendamento: a recorrência precisa deles
    // para gerar os pagamentos na mesma transação.
    return db.appointment.createManyAndReturn({
      data: occurrences.map((occurrence) => ({
        ...data, // companyId e clientId
        ...occurrence, // startAt e endAt
        note: note ?? null,
      })),
      select: { id: true, startAt: true },
    });
  }

  /**
   * Encaixe de alunos numa sessão de turma: o motivo de cada cliente cuja
   * agenda não está livre no horário da sessão (os colegas da mesma sessão não
   * contam para o profissional). Não lança: o encaixe em lote junta todas as
   * recusas antes de responder. Roda na transação de quem chama, com a sessão
   * travada.
   */
  async findClassSessionConflicts(
    db: PrismaClientLike,
    data: ClassSessionAppointmentData,
    clientIds: string[],
  ): Promise<{ clientId: string; message: string }[]> {
    const conflicts: { clientId: string; message: string }[] = [];
    for (const clientId of clientIds) {
      const message = await this.findSlotConflict(
        db,
        { ...data, clientId },
        data.companyId,
      );
      if (message) {
        conflicts.push({ clientId, message });
      }
    }

    return conflicts;
  }

  /**
   * Cria os agendamentos dos alunos numa sessão de turma, dentro da transação
   * de quem chama (o ClassSessionService, que já travou a sessão e conferiu as
   * vagas e, com findClassSessionConflicts, a agenda de cada cliente). O
   * funcionamento também é conferido por quem chama: a sessão avulsa repete o
   * encaixe do agendamento original.
   */
  async createManyInClassSession(
    db: PrismaClientLike,
    { note, ...data }: ClassSessionAppointmentData,
    clientIds: string[],
    /**
     * Aluno com plano "a combinar" do serviço: a aula entra na agenda dele
     * (sessão de pacote, sem cobrança própria). Os demais são avulsos.
     */
    planScheduleOf: Map<string, string> = new Map(),
  ): Promise<void> {
    this.ensureIsNotInThePast(data.startAt);

    await db.appointment.createMany({
      data: clientIds.map((clientId) => ({
        ...data,
        clientId,
        note: note ?? null,
        recurringAppointmentId: planScheduleOf.get(clientId) ?? null,
      })),
    });
  }

  /**
   * Liga um agendamento a uma sessão de turma (o agendamento que vira turma),
   * dentro da transação de quem chama. Só a ligação muda: horário, serviço e
   * profissional já são os da sessão. O filtro pela sessão vazia barra duas
   * conversões simultâneas do mesmo agendamento (409).
   */
  async attachToClassSession(
    db: PrismaClientLike,
    id: string,
    classSessionId: string,
  ): Promise<void> {
    try {
      await db.appointment.update({
        where: { id, classSessionId: null },
        data: { classSessionId, updatedAt: new Date() },
      });
    } catch (error) {
      throw isRecordNotFound(error)
        ? new ConflictException("O agendamento já pertence a uma turma")
        : error;
    }
  }

  /**
   * A criação da recorrência é tudo ou nada, então o erro precisa dizer qual
   * ocorrência o causou. Mantém o tipo do erro (409 de conflito, 400 de horário
   * de funcionamento) e só acrescenta a data e a hora no fuso da empresa.
   */
  private withOccurrence(error: unknown, startAt: Date, timeZone: string) {
    const { day, month, year, hours, minutes } = toZonedParts(
      startAt,
      timeZone,
    );
    const pad = (value: number) => String(value).padStart(2, "0");
    const when = `${pad(day)}/${pad(month)}/${year} às ${pad(hours)}:${pad(minutes)}`;

    if (error instanceof ConflictException) {
      return new ConflictException(`Conflito em ${when}: ${error.message}`);
    }
    if (error instanceof BadRequestException) {
      return new BadRequestException(`Conflito em ${when}: ${error.message}`);
    }

    return error;
  }

  /**
   * Cancela os agendamentos futuros ainda em SCHEDULED ou CONFIRMED que vieram
   * de uma recorrência (a recorrência ou o plano foi cancelado). Preserva o
   * histórico: passados, em andamento, concluídos, no-show e cancelados à mão
   * não são tocados.
   */
  async cancelFutureFromRecurrence(
    db: PrismaClientLike,
    recurringAppointmentId: string,
    from: Date,
  ): Promise<number> {
    const { count } = await db.appointment.updateMany({
      where: {
        recurringAppointmentId,
        status: { in: UPCOMING_STATUSES },
        startAt: { gte: from },
      },
      data: { status: AppointmentStatus.CANCELLED, updatedAt: new Date() },
    });

    return count;
  }

  /**
   * Avulsos concluídos que ainda não tiveram pagamento, de todas as empresas.
   * Só para o job de cobrança: não usar em rotas, que são restritas a uma empresa.
   */
  async findCompletedStandaloneWithoutPayment(): Promise<
    CompletedStandaloneAppointment[]
  > {
    return this.prisma.appointment.findMany({
      where: {
        status: AppointmentStatus.COMPLETED,
        // Recorrência e plano já têm a cobrança deles.
        recurringAppointmentId: null,
        // Atendimento do clube já está pago pela mensalidade.
        clubUsage: { is: null },
        // Não existe linha de pagamento ligada ao agendamento
        payment: { is: null },
        // Serviço sem preço é gratuito: não gera cobrança.
        service: { price: { not: null } },
      },
      select: completedStandaloneSelect,
    });
  }
}
