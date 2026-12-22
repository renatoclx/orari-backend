import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import {
  AppointmentStatus,
  PaymentStatus,
  UserType,
  type WeekDay,
} from "../../../generated/prisma/enums";
import { localDateOf, zonedToUtc } from "../../common/time/time-zone";
import {
  type ClubState,
  clubStateInclude,
  currentTerm,
  termOn,
  todayOf,
} from "./club-state";
import {
  type BenefitBalance,
  balanceOf,
  type ClubRefusal,
  type CoverageState,
  coverageOf,
} from "./club-coverage";
import { type ClubSubscriptionStatus, statusOf } from "./club-status";
import { toDateKey } from "./club.calculations";

const appointmentSelect = {
  id: true,
  startAt: true,
  serviceId: true,
  status: true,
  service: { select: { id: true, name: true } },
  professional: { select: { id: true, name: true } },
} satisfies Prisma.AppointmentSelect;

export type ClubAppointment = Prisma.AppointmentGetPayload<{
  select: typeof appointmentSelect;
}>;

export interface UncoveredAppointment {
  id: string;
  startAt: Date;
  serviceName: string;
}

export const toUncovered = ({
  id,
  startAt,
  service,
}: ClubAppointment): UncoveredAppointment => ({
  id,
  startAt,
  serviceName: service.name,
});

/**
 * O que quem marca escolheu: usar o crédito, cobrar à parte ou liberar fora da
 * regra (só o administrador). Sem escolha, usa o crédito se estiver coberto.
 */
export const CLUB_CHOICES = ["USE", "CHARGE", "RELEASE"] as const;
export type ClubChoice = (typeof CLUB_CHOICES)[number];

export interface ClubActor {
  id: string;
  type: UserType;
}

/** O clube cobre este horário? É o que o dialog da agenda mostra. */
export interface ClubCoverage {
  subscriptionId: string;
  clubName: string;
  covered: boolean;
  reason: ClubRefusal | null;
  weekDays: WeekDay[];
  balance: (Omit<BenefitBalance, "periodEnd"> & { periodEnd: string }) | null;
  price: string | null;
}

export interface ClubMember {
  clubName: string;
  status: ClubSubscriptionStatus;
}

// Mensagem de quando a tela escolheu usar o clube, mas a situação mudou.
const REFUSAL_MESSAGE: Record<ClubRefusal, string> = {
  NOT_STARTED: "o clube ainda não começou nesta data",
  ENDED: "o clube já terminou nesta data",
  SUSPENDED: "o clube está suspenso por falta de pagamento",
  DAY: "o clube não vale neste dia da semana",
  SERVICE: "o serviço não faz parte do clube",
  NO_BALANCE: "não há mais saldo neste período",
};

// Ainda por acontecer: só estes trocam de regra.
const UPCOMING: AppointmentStatus[] = [
  AppointmentStatus.SCHEDULED,
  AppointmentStatus.CONFIRMED,
];

/**
 * Créditos do clube. Todo método recebe a transação de quem chama e trava a
 * assinatura antes de contar: dois pedidos juntos não passam do saldo.
 */
@Injectable()
export class ClubUsageService {
  /** Trava a assinatura e lê o estado atual dela. */
  async lock(tx: Prisma.TransactionClient, id: string): Promise<ClubState> {
    await tx.$queryRaw`SELECT id FROM club_subscriptions WHERE id = ${id} FOR UPDATE`;
    return this.load(tx, id);
  }

  async load(tx: Prisma.TransactionClient, id: string): Promise<ClubState> {
    const state = await tx.clubSubscription.findUnique({
      where: { id },
      include: clubStateInclude,
    });
    if (!state) throw new NotFoundException("Assinatura não encontrada");
    return state;
  }

  // A assinatura do cliente que ainda não encerrou, ou null.
  private async findActive(
    db: Pick<Prisma.TransactionClient, "clubSubscription">,
    clientId: string,
    companyId: string,
  ): Promise<string | null> {
    const found = await db.clubSubscription.findFirst({
      where: { clientId, companyId, endedAt: null },
      select: { id: true },
    });
    return found?.id ?? null;
  }

  /** O clube do cliente, para a agenda avisar assim que ele é escolhido. */
  async member(
    db: Prisma.TransactionClient,
    clientId: string,
    companyId: string,
    now = new Date(),
  ): Promise<ClubMember | null> {
    const id = await this.findActive(db, clientId, companyId);
    if (!id) return null;
    const state = await this.load(db, id);
    const today = todayOf(state, now);
    return {
      clubName: currentTerm(state, today).club.name,
      status: statusOf(state, today),
    };
  }

  /**
   * Consulta para a agenda, antes de marcar. `appointmentId`: ao alterar, o
   * crédito do próprio agendamento não conta como gasto.
   */
  async coverage(
    db: Prisma.TransactionClient,
    query: {
      companyId: string;
      clientId: string;
      serviceId: string;
      startAt: Date;
      appointmentId?: string;
    },
    now = new Date(),
  ): Promise<ClubCoverage | null> {
    const id = await this.findActive(db, query.clientId, query.companyId);
    if (!id) return null;
    const service = await db.service.findFirst({
      where: { id: query.serviceId, companyId: query.companyId },
      select: { price: true },
    });
    if (!service) throw new NotFoundException("Serviço não encontrado");

    const loaded = await this.load(db, id);
    const state = {
      ...loaded,
      usages: loaded.usages.filter(
        (usage) =>
          !query.appointmentId || usage.appointmentId !== query.appointmentId,
      ),
    };
    const date = localDateOf(query.startAt, state.company.timezone);
    const today = todayOf(state, now);
    const result = coverageOf(state, {
      serviceId: query.serviceId,
      date,
      today,
    });
    const term = termOn(state.terms, date) ?? currentTerm(state, today);
    const balance = result.benefit && balanceOf(state, result.benefit, date);
    return {
      subscriptionId: id,
      clubName: term.club.name,
      covered: result.covered,
      reason: result.covered ? null : result.reason,
      weekDays: term.weekDays,
      balance: balance && {
        ...balance,
        periodEnd: toDateKey(balance.periodEnd),
      },
      price: service.price?.toFixed(2) ?? null,
    };
  }

  /**
   * Aplica a escolha a um agendamento recém-gravado, na transação dele. A
   * cobertura é decidida de novo aqui, com a assinatura travada: a tela pode ter
   * mostrado um saldo que outro agendamento acabou de usar.
   */
  async apply(
    tx: Prisma.TransactionClient,
    appointment: {
      id: string;
      companyId: string;
      clientId: string;
      serviceId: string;
      startAt: Date;
    },
    choice: ClubChoice | undefined,
    actor: ClubActor | undefined,
    now = new Date(),
  ): Promise<void> {
    if (choice === "CHARGE") return;
    if (choice === "RELEASE" && actor?.type !== UserType.ADMIN) {
      throw new ForbiddenException("Só o administrador libera pelo clube");
    }
    const id = await this.findActive(
      tx,
      appointment.clientId,
      appointment.companyId,
    );
    if (!id) {
      if (!choice) return;
      throw new ConflictException("O cliente não participa mais de um clube");
    }
    // Já cobrado (ou recebido adiantado): com o clube, pagaria duas vezes.
    const charges = await tx.payment.count({
      where: {
        appointmentId: appointment.id,
        deletedAt: null,
        status: { not: PaymentStatus.CANCELLED },
      },
    });
    if (charges > 0) {
      if (!choice) return;
      throw new ConflictException(
        "O agendamento já tem uma cobrança. Exclua o pagamento antes de passar para o clube",
      );
    }

    const state = await this.lock(tx, id);
    const date = localDateOf(appointment.startAt, state.company.timezone);
    const today = todayOf(state, now);
    const link = { subscriptionId: id, appointmentId: appointment.id };
    if (choice === "RELEASE") {
      const term = termOn(state.terms, date) ?? currentTerm(state, today);
      await tx.clubUsage.create({
        data: {
          ...link,
          commissionPercent: term.commissionPercent,
          releasedById: actor!.id,
        },
      });
      return;
    }

    const result = coverageOf(state, {
      serviceId: appointment.serviceId,
      date,
      today,
    });
    if (!result.covered) {
      if (!choice) return;
      throw new ConflictException(
        `Não foi possível usar o clube: ${REFUSAL_MESSAGE[result.reason]}`,
      );
    }
    await tx.clubUsage.create({
      data: {
        ...link,
        benefitId: result.benefit.id,
        periodStart: result.periodStart,
        commissionPercent: result.commissionPercent,
      },
    });
  }

  /**
   * O agendamento mudou de data, serviço ou cliente: confere de novo. Sem
   * escolha, quem usava crédito continua se ainda estiver coberto (senão, volta
   * a ser cobrado), o liberado continua liberado para o mesmo cliente, e quem
   * era cobrado continua cobrado.
   */
  async reapply(
    tx: Prisma.TransactionClient,
    appointment: Parameters<ClubUsageService["apply"]>[1],
    {
      choice,
      actor,
      sameClient,
    }: { choice?: ClubChoice; actor?: ClubActor; sameClient: boolean },
    now = new Date(),
  ): Promise<void> {
    const usage = await tx.clubUsage.findUnique({
      where: { appointmentId: appointment.id },
      select: { id: true, benefitId: true },
    });
    if (!choice) {
      // Outro cliente: vale o clube dele, como num agendamento novo.
      if (sameClient && (!usage || !usage.benefitId)) return;
    }
    if (usage) await tx.clubUsage.delete({ where: { id: usage.id } });
    await this.apply(tx, appointment, choice, actor, now);
  }

  /** Devolve o crédito de uma falta (só o administrador). */
  async returnCredit(
    db: Prisma.TransactionClient,
    appointmentId: string,
    companyId: string,
    userId: string,
    now = new Date(),
  ): Promise<void> {
    const usage = await db.clubUsage.findFirst({
      where: { appointmentId, appointment: { companyId } },
      select: {
        id: true,
        benefitId: true,
        returnedAt: true,
        appointment: { select: { status: true } },
      },
    });
    if (!usage) throw new NotFoundException("Crédito do clube não encontrado");
    if (usage.appointment.status !== AppointmentStatus.NO_SHOW) {
      throw new BadRequestException("Só se devolve o crédito de uma falta");
    }
    if (!usage.benefitId) {
      throw new BadRequestException("Este atendimento não gastou crédito");
    }
    if (usage.returnedAt) {
      throw new ConflictException("O crédito já foi devolvido");
    }
    await db.clubUsage.update({
      where: { id: usage.id },
      data: { returnedAt: now, returnedById: userId, updatedAt: now },
    });
  }

  /**
   * Separa os atendimentos que o clube cobre, na ordem da agenda: cada um já
   * desconta o saldo do seguinte.
   */
  split(state: CoverageState, appointments: ClubAppointment[], now: Date) {
    // Cópia rasa: a contagem simulada não altera o estado de quem chamou.
    const draft = { ...state, usages: [...state.usages] };
    const today = todayOf(state, now);
    const covered: {
      appointment: ClubAppointment;
      benefitId: string;
      periodStart: Date;
      commissionPercent: Prisma.Decimal;
    }[] = [];
    const uncovered: ClubAppointment[] = [];

    for (const appointment of [...appointments].sort(
      (a, b) => a.startAt.getTime() - b.startAt.getTime(),
    )) {
      const result = coverageOf(
        draft,
        {
          serviceId: appointment.serviceId,
          date: localDateOf(appointment.startAt, state.company.timezone),
          today,
        },
        { ignorePayment: true },
      );
      if (!result.covered) {
        uncovered.push(appointment);
        continue;
      }
      const { benefit, periodStart, commissionPercent } = result;
      covered.push({
        appointment,
        benefitId: benefit.id,
        periodStart,
        commissionPercent,
      });
      draft.usages.push({
        appointmentId: appointment.id,
        benefitId: benefit.id,
        periodStart,
        appointment: { status: appointment.status },
      });
    }
    return { covered, uncovered };
  }

  /** Reserva os créditos; devolve os que ficaram de fora. */
  async reserve(
    tx: Prisma.TransactionClient,
    subscriptionId: string,
    appointments: ClubAppointment[],
    now: Date,
  ): Promise<ClubAppointment[]> {
    if (appointments.length === 0) return [];
    const state = await this.load(tx, subscriptionId);
    const { covered, uncovered } = this.split(state, appointments, now);
    await tx.clubUsage.createMany({
      data: covered.map(({ appointment, ...usage }) => ({
        ...usage,
        subscriptionId,
        appointmentId: appointment.id,
      })),
    });
    return uncovered;
  }

  /**
   * Solta as reservas de `from` em diante e devolve os atendimentos por
   * acontecer. Vem antes de mudar as regras: a reserva aponta para o benefício
   * antigo. Liberados pelo administrador não mudam.
   */
  async detach(
    tx: Prisma.TransactionClient,
    state: ClubState,
    from: Date,
    now: Date,
  ): Promise<ClubAppointment[]> {
    const usages = await tx.clubUsage.findMany({
      where: {
        subscriptionId: state.id,
        benefitId: { not: null },
        appointment: {
          startAt: { gte: this.midnight(from, state.company.timezone) },
          // A partir de hoje, o que já aconteceu fica com a regra do dia.
          status:
            from > todayOf(state, now)
              ? undefined
              : { in: [...UPCOMING, AppointmentStatus.CANCELLED] },
        },
      },
      select: { id: true, appointment: { select: appointmentSelect } },
    });
    await tx.clubUsage.deleteMany({
      where: { id: { in: usages.map((usage) => usage.id) } },
    });
    return usages
      .map((usage) => usage.appointment)
      .filter(({ status }) => UPCOMING.includes(status));
  }

  /** Reservas e liberações por acontecer depois do último dia do clube. */
  async upcomingAfter(
    tx: Prisma.TransactionClient,
    state: ClubState,
    lastDay: Date,
  ): Promise<ClubAppointment[]> {
    const usages = await tx.clubUsage.findMany({
      where: this.afterWhere(state, lastDay),
      select: { appointment: { select: appointmentSelect } },
      orderBy: { appointment: { startAt: "asc" } },
    });
    return usages.map((usage) => usage.appointment);
  }

  /** O clube termina: o que vem depois do último dia volta a ser normal. */
  async releaseAfter(
    tx: Prisma.TransactionClient,
    state: ClubState,
    lastDay: Date,
  ): Promise<void> {
    await tx.clubUsage.deleteMany({ where: this.afterWhere(state, lastDay) });
  }

  /**
   * O adiantado começou depois do previsto (ou nunca): os atendimentos de antes
   * do começo real não eram do clube, mesmo os já concluídos.
   */
  async releaseBeforeStart(
    tx: Prisma.TransactionClient,
    state: ClubState,
    termId: string,
    start: Date | null,
  ): Promise<void> {
    await tx.clubUsage.deleteMany({
      where: {
        subscriptionId: state.id,
        benefit: { termId },
        appointment: start
          ? { startAt: { lt: this.midnight(start, state.company.timezone) } }
          : undefined,
      },
    });
  }

  /**
   * Horários já marcados que podem passar para o clube: avulsos, por acontecer
   * e ainda sem cobrança. Recorrência, pacote e turma não usam créditos.
   */
  findTransferable(
    db: Prisma.TransactionClient,
    companyId: string,
    clientId: string,
    now: Date,
  ): Promise<ClubAppointment[]> {
    return db.appointment.findMany({
      where: {
        companyId,
        clientId,
        recurringAppointmentId: null,
        classSessionId: null,
        status: { in: UPCOMING },
        startAt: { gte: now },
        payment: { is: null },
        clubUsage: { is: null },
      },
      select: appointmentSelect,
      orderBy: { startAt: "asc" },
    });
  }

  private afterWhere(
    state: ClubState,
    lastDay: Date,
  ): Prisma.ClubUsageWhereInput {
    const next = new Date(lastDay.getTime() + 86_400_000);
    return {
      subscriptionId: state.id,
      appointment: {
        startAt: { gte: this.midnight(next, state.company.timezone) },
        status: { in: UPCOMING },
      },
    };
  }

  // Meia-noite do dia no relógio da empresa.
  private midnight(date: Date, timeZone: string): Date {
    return zonedToUtc(
      {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        hours: 0,
        minutes: 0,
      },
      timeZone,
    );
  }
}
