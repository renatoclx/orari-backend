import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "../../../generated/prisma/client";
import {
  AppointmentStatus,
  PlanBillingType,
} from "../../../generated/prisma/enums";
import { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { formatTimeOfDay } from "../../common/time/time-of-day";
import {
  localDateOf,
  zonedToUtc,
  zonedWeekOf,
} from "../../common/time/time-zone";
import { PrismaService } from "../../prisma/prisma.service";
import { LONG_TRANSACTION_TIMEOUT_MS } from "../../prisma/transaction-options";
import { CompanyService } from "../company/company.service";
import { PaymentService } from "../payment/payment.service";
import {
  PlanResponse,
  PlanService,
  PlanServiceResponse,
} from "../plan/plan.service";
import { RecurringDayDto } from "../recurring-appointment/dto/recurring-day.dto";
import { RecurringAppointmentService } from "../recurring-appointment/recurring-appointment.service";
import {
  calculateDueDates,
  calculateEndDate,
  calculatePlanPricing,
  expectedFlexibleSessions,
} from "./client-plan.calculations";
import { ClientPlanScheduleDto } from "./dto/client-plan-schedule.dto";
import {
  ChangeClientPlanDto,
  CreateClientPlanDto,
} from "./dto/create-client-plan.dto";
import {
  ClientPlanStatus,
  FindClientPlansQueryDto,
  type ClientPlanSortKey,
} from "./dto/find-client-plans-query.dto";
import { buildOrderBy, type SortDir } from "../../common/sort/build-order-by";
import { byNormalizedName } from "../../common/sort/common-orders";

/**
 * A contratação é devolvida com os dados relacionados que as telas desenham sem
 * novas chamadas (só o necessário) e com a agenda de cada serviço. As relações
 * são lidas pela chave, sem filtrar exclusão lógica nem inatividade: pessoa,
 * plano ou serviço excluídos ou inativados depois continuam com o nome.
 */
const withDetails = {
  include: {
    client: { select: { id: true, name: true, photoUrl: true } },
    plan: { select: { id: true, name: true } },
    recurringAppointments: {
      select: {
        id: true,
        serviceId: true,
        professionalId: true,
        isActive: true,
        // Turma em que o serviço do plano está encaixado, ou null.
        classGroupId: true,
        // Agenda "a combinar": aulas por semana (null = dias fixos).
        weeklyQuota: true,
        // Período da agenda: a combinar pode começar ou terminar no meio da
        // contratação, quando a agenda é alterada.
        startDate: true,
        endDate: true,
        service: {
          select: { id: true, name: true, color: true, duration: true },
        },
        professional: { select: { id: true, name: true, photoUrl: true } },
        // Dias da semana na ordem natural (segunda a domingo), depois por horário.
        days: {
          select: { weekDay: true, startTime: true, endTime: true },
          orderBy: [{ weekDay: "asc" }, { startTime: "asc" }],
        },
      },
      orderBy: { createdAt: "asc" },
    },
  },
} satisfies Prisma.ClientPlanDefaultArgs;

type ClientPlanRow = Prisma.ClientPlanGetPayload<typeof withDetails>;

// Como a API devolve: os horários dos dias saem como "HH:MM", como nas recorrências.
export type ClientPlanResponse = Omit<
  ClientPlanRow,
  "recurringAppointments"
> & {
  recurringAppointments: (Omit<
    ClientPlanRow["recurringAppointments"][number],
    "days"
  > & {
    days: RecurringDayDto[];
    /** A combinar: aulas da semana atual que já contam na cota (só na consulta). */
    weekUsed: number | null;
  })[];
  /** Andamento das sessões do plano (só na consulta de uma contratação). */
  progress?: ClientPlanProgress;
};

/**
 * Andamento: sessões previstas (as não canceladas dos dias fixos e as aulas
 * previstas da agenda a combinar), realizadas, faltas e o início da próxima.
 */
export type ClientPlanProgress = {
  total: number;
  completed: number;
  noShows: number;
  nextAt: Date | null;
};

/**
 * Contratações pertencem à empresa do usuário autenticado; as de outras empresas
 * se comportam como inexistentes (404).
 *
 * Este service coordena a contratação, mas não grava as tabelas de outros
 * módulos: as agendas são criadas pelo RecurringAppointmentService e os
 * pagamentos pelo PaymentService, todos na mesma transação. As contas de
 * valores e datas ficam em client-plan.calculations.ts.
 */
// Dias fixos das agendas de um serviço (a combinar não tem dias).
function fixedDaysOf(schedules: { days?: unknown[] }[]): number {
  return schedules.reduce(
    (total, schedule) => total + (schedule.days ?? []).length,
    0,
  );
}

/** Cota semanal da agenda a combinar: a frequência menos os dias fixos. */
export function flexibleQuota(
  sessionsPerWeek: number,
  schedules: { days?: unknown[] }[],
): number {
  return sessionsPerWeek - fixedDaysOf(schedules);
}

// Ordem por coluna da listagem. Cliente e plano pelo nome deles; no mesmo
// cliente (ou plano), a contratação mais recente vem primeiro.
const newestFirst = { startDate: "desc" as const };
const CLIENT_PLAN_ORDER: Record<
  ClientPlanSortKey,
  (dir: SortDir) => Prisma.ClientPlanOrderByWithRelationInput[]
> = {
  client: (dir) => [{ client: byNormalizedName(dir) }, newestFirst],
  plan: (dir) => [{ plan: byNormalizedName(dir) }, newestFirst],
  period: (dir) => [{ startDate: dir }],
  total: (dir) => [{ totalAmount: dir }],
};

@Injectable()
export class ClientPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planService: PlanService,
    private readonly companyService: CompanyService,
    private readonly recurringAppointmentService: RecurringAppointmentService,
    private readonly paymentService: PaymentService,
  ) {}

  async create(
    dto: CreateClientPlanDto,
    companyId: string,
    // Troca de plano: encerra a antiga antes (libera os horários) e liga as
    // duas depois, na mesma transação da contratação nova.
    replacement?: {
      before: (tx: Prisma.TransactionClient) => Promise<void>;
      after: (tx: Prisma.TransactionClient, newId: string) => Promise<void>;
    },
  ): Promise<ClientPlanResponse> {
    // Validações que só leem: rodam antes de abrir a transação.
    const plan = await this.planService.findOne(dto.planId, companyId);
    const period = this.ensurePlanCanBeContracted(plan, dto.months);
    this.ensureSchedulesCoverPlan(dto.schedules, plan);

    const timeZone = await this.companyService.getTimeZone(companyId);
    const startDate = this.resolveStartDate(dto.startDate, timeZone);
    const endDate = calculateEndDate(startDate, dto.months);

    const pricing = calculatePlanPricing({
      billingType: dto.billingType,
      months: dto.months,
      monthlyPrice: plan.monthlyPrice,
      discountPercent: period.discountPercent,
      monthlyDiscountPercent: period.monthlyDiscountPercent,
    });
    const dueDates = dto.firstDueDate
      ? calculateDueDates(dto.firstDueDate, pricing.paymentAmounts.length)
      : [];

    // Contratação, agendas e pagamentos nascem juntos: se algum horário
    // conflitar (ou o cliente/profissional for inválido), nada é gravado.
    const clientPlanId = await this.prisma.$transaction(
      async (tx) => {
        await replacement?.before(tx);
        const clientPlan = await tx.clientPlan.create({
          data: {
            companyId,
            clientId: dto.clientId,
            planId: dto.planId,
            billingType: dto.billingType,
            months: dto.months,
            startDate,
            endDate,
            // Valores congelados: mudar o plano depois não altera a contratação.
            monthlyAmount: plan.monthlyPrice,
            discountPercent: pricing.discountPercent,
            totalAmount: pricing.totalAmount,
            firstDueDate: dto.firstDueDate ?? null,
          },
        });

        // Uma recorrência por agenda (um serviço pode ter mais de uma, em turmas
        // diferentes); ela também valida cliente e profissional.
        for (const schedule of dto.schedules) {
          await this.recurringAppointmentService.createForClientPlan(
            tx,
            {
              ...schedule,
              clientPlanId: clientPlan.id,
              clientId: dto.clientId,
              startDate,
              endDate,
              // A combinar: a cota da semana é o que os dias fixos do serviço
              // não cobrem da frequência do plano.
              weeklyQuota: schedule.flexible
                ? flexibleQuota(
                    plan.services.find(
                      (item) => item.id === schedule.serviceId,
                    )!.sessionsPerWeek,
                    dto.schedules.filter(
                      (item) => item.serviceId === schedule.serviceId,
                    ),
                  )
                : undefined,
            },
            companyId,
            timeZone,
          );
        }

        await this.paymentService.createForClientPlan(
          tx,
          companyId,
          clientPlan.id,
          pricing.paymentAmounts.map((amount, index) => ({
            amount,
            dueDate: dueDates[index] ?? null,
          })),
        );

        await replacement?.after(tx, clientPlan.id);
        return clientPlan.id;
      },
      // Um plano longo gera centenas de agendamentos (ver transaction-options).
      { timeout: LONG_TRANSACTION_TIMEOUT_MS },
    );

    return this.findOne(clientPlanId, companyId);
  }

  /**
   * Cancela a contratação, sem multa e sem reembolso. Encerra as agendas dos
   * serviços (agendamentos futuros viram CANCELLED) e, no mensal, cancela as
   * parcelas a vencer. No integral, o pagamento não muda: é feito no ato.
   */
  /**
   * Troca de plano: a contratação atual termina na véspera da data da troca e
   * uma nova, do mesmo cliente, começa nela, tudo ou nada. As aulas da antiga a
   * partir da troca são canceladas e, no mensal, as parcelas que vencem dali em
   * diante também. A antiga fica marcada como trocada pela nova (não conta como
   * cancelamento). No integral, o valor não usado é resolvido fora do sistema.
   */
  async changePlan(
    id: string,
    dto: ChangeClientPlanDto,
    companyId: string,
  ): Promise<ClientPlanResponse> {
    const current = await this.findOne(id, companyId);
    const timeZone = await this.companyService.getTimeZone(companyId);
    const today = localDateOf(new Date(), timeZone);
    const changeDate = dto.startDate ?? today;

    if (current.cancelledAt) {
      throw new BadRequestException("A contratação está cancelada");
    }
    if (current.replacedById) {
      throw new BadRequestException("A contratação já foi trocada");
    }
    if (current.endDate < today) {
      throw new BadRequestException("A contratação já terminou");
    }
    if (changeDate <= current.startDate) {
      throw new BadRequestException(
        "A troca precisa ser depois do início da contratação atual; antes de ela começar, cancele e faça uma nova",
      );
    }
    if (changeDate > current.endDate) {
      throw new BadRequestException(
        "A troca precisa ser dentro do período da contratação atual",
      );
    }

    const lastDay = new Date(changeDate.getTime() - 86_400_000);
    const from = zonedToUtc(
      {
        year: changeDate.getUTCFullYear(),
        month: changeDate.getUTCMonth() + 1,
        day: changeDate.getUTCDate(),
        hours: 0,
        minutes: 0,
      },
      timeZone,
    );

    return this.create(
      { ...dto, clientId: current.clientId, startDate: changeDate },
      companyId,
      {
        before: async (tx) => {
          // Só troca se ninguém trocou nem cancelou antes (dois pedidos juntos).
          const { count } = await tx.clientPlan.updateMany({
            where: { id, companyId, cancelledAt: null, replacedById: null },
            data: { endDate: lastDay, updatedAt: new Date() },
          });
          if (count === 0) {
            throw new BadRequestException(
              "A contratação já foi trocada ou cancelada",
            );
          }
          await this.recurringAppointmentService.endForClientPlanAt(
            tx,
            id,
            lastDay,
            from,
            companyId,
          );
          if (current.billingType === PlanBillingType.MONTHLY) {
            await this.paymentService.cancelUpcomingForClientPlan(
              tx,
              id,
              changeDate,
            );
          }
        },
        after: async (tx, newId) => {
          await tx.clientPlan.update({
            where: { id },
            data: { replacedById: newId },
          });
        },
      },
    );
  }

  async cancel(id: string, companyId: string): Promise<ClientPlanResponse> {
    const clientPlan = await this.findOne(id, companyId);
    const timeZone = await this.companyService.getTimeZone(companyId);
    const today = localDateOf(new Date(), timeZone);

    if (clientPlan.cancelledAt) {
      throw new BadRequestException("A contratação já está cancelada");
    }
    if (clientPlan.endDate < today) {
      throw new BadRequestException(
        "A contratação já terminou e não pode ser cancelada",
      );
    }

    await this.prisma.$transaction(async (tx) => {
      // Só cancela se ainda não estiver cancelada: dois cancelamentos ao mesmo
      // tempo passam pela checagem acima, mas apenas o primeiro altera a linha.
      const { count } = await tx.clientPlan.updateMany({
        where: { id, companyId, cancelledAt: null },
        data: { cancelledAt: new Date(), updatedAt: new Date() },
      });
      if (count === 0) {
        throw new BadRequestException("A contratação já está cancelada");
      }

      await this.recurringAppointmentService.endForClientPlan(
        tx,
        id,
        companyId,
      );

      if (clientPlan.billingType === PlanBillingType.MONTHLY) {
        await this.paymentService.cancelUpcomingForClientPlan(tx, id, today);
      }
    });

    return this.findOne(id, companyId);
  }

  async findAll(
    {
      page,
      limit,
      clientId,
      planId,
      status,
      sortBy,
      sortDir,
    }: FindClientPlansQueryDto,
    companyId: string,
  ): Promise<PaginatedResult<ClientPlanResponse>> {
    const where: Prisma.ClientPlanWhereInput = {
      companyId,
      clientId,
      planId,
      ...(await this.statusFilter(status, companyId)),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.clientPlan.findMany({
        where,
        ...withDetails,
        orderBy: buildOrderBy(CLIENT_PLAN_ORDER, sortBy, sortDir, "client"),
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.clientPlan.count({ where }),
    ]);

    return {
      items: items.map((item) => this.toResponse(item)),
      total,
      page,
      limit,
    };
  }

  async findOne(id: string, companyId: string): Promise<ClientPlanResponse> {
    const clientPlan = await this.prisma.clientPlan.findFirst({
      where: { id, companyId },
      ...withDetails,
    });

    if (!clientPlan) {
      throw new NotFoundException("Contratação de plano não encontrada");
    }

    // A combinar: quantas aulas da semana atual já contam na cota (as não
    // canceladas; a falta conta), como no encaixe.
    const flexible = clientPlan.recurringAppointments.filter(
      (recurring) => recurring.weeklyQuota !== null,
    );
    const weekUsed = new Map<string, number>();
    if (flexible.length > 0) {
      const timeZone = await this.companyService.getTimeZone(companyId);
      const week = zonedWeekOf(new Date(), timeZone);
      for (const recurring of flexible) {
        weekUsed.set(
          recurring.id,
          // As aulas a combinar do serviço (a agenda pode ter mudado na semana).
          await this.prisma.appointment.count({
            where: {
              recurringAppointment: {
                clientPlanId: clientPlan.id,
                serviceId: recurring.serviceId,
                weeklyQuota: { not: null },
              },
              status: { not: AppointmentStatus.CANCELLED },
              startAt: week,
            },
          }),
        );
      }
    }

    return {
      ...this.toResponse(clientPlan, weekUsed),
      progress: await this.progressOf(clientPlan),
    };
  }

  // Andamento da contratação para o resumo do topo do detalhe.
  private async progressOf(row: ClientPlanRow): Promise<ClientPlanProgress> {
    const ofPlan = { recurringAppointment: { clientPlanId: row.id } };
    const [fixed, completed, noShows, next] = await Promise.all([
      this.prisma.appointment.count({
        where: {
          recurringAppointment: { clientPlanId: row.id, weeklyQuota: null },
          status: { not: AppointmentStatus.CANCELLED },
        },
      }),
      this.prisma.appointment.count({
        where: { ...ofPlan, status: AppointmentStatus.COMPLETED },
      }),
      this.prisma.appointment.count({
        where: { ...ofPlan, status: AppointmentStatus.NO_SHOW },
      }),
      this.prisma.appointment.findFirst({
        where: {
          ...ofPlan,
          status: {
            in: [AppointmentStatus.SCHEDULED, AppointmentStatus.CONFIRMED],
          },
          startAt: { gte: new Date() },
        },
        orderBy: { startAt: "asc" },
        select: { startAt: true },
      }),
    ]);
    // A combinar: as aulas previstas no período da agenda, como na comissão.
    const flexible = row.recurringAppointments.reduce(
      (sum, recurring) =>
        recurring.weeklyQuota === null
          ? sum
          : sum +
            expectedFlexibleSessions(
              recurring.startDate,
              recurring.endDate ?? row.endDate,
              recurring.weeklyQuota,
            ),
      0,
    );
    return {
      total: fixed + flexible,
      completed,
      noShows,
      nextAt: next?.startAt ?? null,
    };
  }

  /**
   * O plano precisa estar ativo, com todos os serviços ativos e com um período
   * do número de meses escolhido. Devolve esse período (com os descontos).
   */
  private ensurePlanCanBeContracted(plan: PlanResponse, months: number) {
    if (!plan.isActive) {
      throw new ConflictException("Plano inativo");
    }

    const inactive = plan.services.filter((service) => !service.isActive);
    if (inactive.length > 0) {
      throw new ConflictException(
        `O plano tem serviços inativos: ${inactive.map((service) => service.name).join(", ")}`,
      );
    }

    const period = plan.periods.find((item) => item.months === months);
    if (!period) {
      throw new BadRequestException(
        `O plano não tem período de ${months} ${months === 1 ? "mês" : "meses"}`,
      );
    }

    return period;
  }

  /**
   * Cada serviço do plano precisa de agenda, e nada além deles. Um serviço pode
   * ter mais de uma agenda (ex.: segunda numa turma, quinta em outra): cada uma
   * vira uma recorrência, e a soma dos dias fecha a frequência do plano.
   */
  private ensureSchedulesCoverPlan(
    schedules: ClientPlanScheduleDto[],
    plan: PlanResponse,
  ) {
    // A agenda "a combinar" não tem dias nem turma, e o serviço tem no máximo
    // uma. Ela pode vir junto de dias fixos (agenda mista): completa a frequência.
    for (const schedule of schedules.filter((item) => item.flexible)) {
      if ((schedule.days ?? []).length > 0 || schedule.classGroupId) {
        throw new BadRequestException(
          "A agenda a combinar não tem dias nem turma: a turma é escolhida a cada aula",
        );
      }
      const flexibles = schedules.filter(
        (item) => item.serviceId === schedule.serviceId && item.flexible,
      );
      if (flexibles.length > 1) {
        throw new BadRequestException(
          "Um serviço tem no máximo uma agenda a combinar",
        );
      }
    }

    const scheduled = schedules.map((schedule) => schedule.serviceId);
    const planServiceIds = plan.services.map((service) => service.id);
    const missing = plan.services.filter(
      (service) => !scheduled.includes(service.id),
    );
    const extra = scheduled.filter((id) => !planServiceIds.includes(id));

    if (missing.length > 0 || extra.length > 0) {
      throw new BadRequestException(
        "Informe uma agenda para cada serviço do plano, e somente para eles" +
          (missing.length > 0
            ? `. Faltam: ${missing.map((service) => service.name).join(", ")}`
            : ""),
      );
    }

    // A mesma turma em duas agendas do serviço: os dias vão numa agenda só.
    const groups = schedules
      .filter((schedule) => schedule.classGroupId)
      .map((schedule) => `${schedule.serviceId}:${schedule.classGroupId}`);
    if (new Set(groups).size !== groups.length) {
      throw new BadRequestException(
        "A mesma turma aparece em duas agendas: escolha os dias dela numa só",
      );
    }

    // A frequência do plano é exata: cada horário é um atendimento semanal (o
    // mesmo dia pode ter dois horários que não se sobrepõem), somando as agendas.
    for (const service of plan.services) {
      const ofService = schedules.filter(
        (schedule) => schedule.serviceId === service.id,
      );
      const days = fixedDaysOf(ofService);
      // Com a combinar, os dias fixos ficam abaixo da frequência e a cota da
      // semana é o que falta (ao menos uma aula).
      if (ofService.some((schedule) => schedule.flexible)) {
        if (days >= service.sessionsPerWeek) {
          throw new BadRequestException(
            `${service.name}: os dias fixos já completam a frequência; tire a agenda a combinar`,
          );
        }
        continue;
      }
      if (days !== service.sessionsPerWeek) {
        throw new BadRequestException(this.frequencyMessage(service));
      }
    }
  }

  // Ex.: "Pilates: escolha 2 dias da semana (o plano prevê 2 atendimentos por semana)".
  private frequencyMessage({ name, sessionsPerWeek }: PlanServiceResponse) {
    const days = sessionsPerWeek === 1 ? "1 dia" : `${sessionsPerWeek} dias`;
    const sessions =
      sessionsPerWeek === 1
        ? "1 atendimento"
        : `${sessionsPerWeek} atendimentos`;

    return `${name}: escolha ${days} da semana (o plano prevê ${sessions} por semana)`;
  }

  /**
   * Sem data, a contratação começa hoje no calendário da empresa. Uma data
   * futura é aceita; uma passada, não, porque o período pago já estaria correndo.
   */
  private resolveStartDate(startDate: Date | undefined, timeZone: string) {
    const today = localDateOf(new Date(), timeZone);

    if (!startDate) {
      return today;
    }

    if (startDate < today) {
      throw new BadRequestException("startDate não pode ser uma data passada");
    }

    return startDate;
  }

  /**
   * Situação da contratação, com "hoje" no fuso da empresa: ativa é a não
   * cancelada que ainda não terminou (inclui as que vão começar); encerrada é a
   * não cancelada cuja data final já passou. Sem o filtro, nem consulta o fuso.
   */
  private async statusFilter(
    status: ClientPlanStatus | undefined,
    companyId: string,
  ): Promise<Prisma.ClientPlanWhereInput> {
    if (!status) {
      return {};
    }
    if (status === "cancelled") {
      return { cancelledAt: { not: null } };
    }

    const today = localDateOf(
      new Date(),
      await this.companyService.getTimeZone(companyId),
    );

    return status === "active"
      ? { cancelledAt: null, endDate: { gte: today } }
      : { cancelledAt: null, endDate: { lt: today } };
  }

  // Os horários dos dias saem como "HH:MM", como nas recorrências.
  private toResponse(
    row: ClientPlanRow,
    weekUsed = new Map<string, number>(),
  ): ClientPlanResponse {
    return {
      ...row,
      recurringAppointments: row.recurringAppointments.map(
        ({ days, ...recurring }) => ({
          ...recurring,
          weekUsed: weekUsed.get(recurring.id) ?? null,
          days: days.map((day) => ({
            weekDay: day.weekDay,
            startTime: formatTimeOfDay(day.startTime),
            endTime: formatTimeOfDay(day.endTime),
          })),
        }),
      ),
    };
  }
}
