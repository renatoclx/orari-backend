import { Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import { AppointmentStatus } from "../../../generated/prisma/enums";
import { localDateOf, zonedToUtc } from "../../common/time/time-zone";
import { type ClubState, clubStateInclude, todayOf } from "./club-state";
import { type CoverageState, coverageOf } from "./club-coverage";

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
