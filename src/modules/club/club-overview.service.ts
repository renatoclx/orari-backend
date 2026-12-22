import { Injectable } from "@nestjs/common";
import {
  AppointmentStatus,
  PaymentStatus,
} from "../../../generated/prisma/enums";
import type { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { periodOf, type Period } from "../../common/time/report-period";
import { localDateOf, zonedToUtc } from "../../common/time/time-zone";
import { PrismaService } from "../../prisma/prisma.service";
import { CompanyService } from "../company/company.service";
import { addDays, toDateKey } from "./club.calculations";
import {
  averageVisits,
  daysAway,
  IN_USE_STATUSES,
  summarizeUsage,
  USAGE_WINDOW_DAYS,
} from "./club-overview.calculations";
import {
  type ClubState,
  clubStateInclude,
  currentTerm,
  termOn,
} from "./club-state";
import { type ClubSubscriptionStatus, statusOf } from "./club-status";
import type {
  ClubAwayQueryDto,
  ClubOverviewQueryDto,
} from "./dto/club-overview-query.dto";

type OpenStatus = Exclude<ClubSubscriptionStatus, "ENDED">;

export interface AwaySubscriber {
  subscriptionId: string;
  client: {
    id: string;
    name: string;
    photoUrl: string | null;
    phone: string | null;
  };
  clubName: string;
  lastVisitAt: Date | null;
  daysAway: number;
}

const clubSelect = { select: { id: true, name: true } } as const;

/**
 * Visão geral do clube (ver docs/business-rules/clube.md). Só leitura: as
 * contas ficam em club-overview.calculations.ts.
 */
@Injectable()
export class ClubOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly companyService: CompanyService,
  ) {}

  async overview(
    { from, to }: ClubOverviewQueryDto,
    companyId: string,
    now = new Date(),
  ) {
    const timeZone = await this.companyService.getTimeZone(companyId);
    const period = periodOf(from, to, timeZone, now);
    const today = localDateOf(now, timeZone);
    const states = await this.openStates(companyId);

    const [inPeriod, open, usage, away] = await Promise.all([
      this.periodNumbers(companyId, period, timeZone),
      this.openPayments(companyId, today),
      this.usage(companyId, today, timeZone),
      this.awayFrom(states, companyId, timeZone, now),
    ]);
    return {
      period: inPeriod,
      today: {
        subscribers: this.countByStatus(states, today),
        ...open,
        away: away.length,
      },
      usage,
    };
  }

  /** Quem está sumindo, do mais sumido ao menos. */
  async away(
    { page, limit }: ClubAwayQueryDto,
    companyId: string,
    now = new Date(),
  ): Promise<PaginatedResult<AwaySubscriber>> {
    const timeZone = await this.companyService.getTimeZone(companyId);
    const today = localDateOf(now, timeZone);
    const all = await this.awayFrom(
      await this.openStates(companyId),
      companyId,
      timeZone,
      now,
    );
    const pageItems = all.slice((page - 1) * limit, page * limit);
    const contacts = await this.prisma.contact.findMany({
      where: {
        peopleId: { in: pageItems.map(({ state }) => state.clientId) },
        isPrincipal: true,
        deletedAt: null,
      },
      select: { peopleId: true, phone: true },
    });
    const phones = new Map(contacts.map((row) => [row.peopleId, row.phone]));
    return {
      items: pageItems.map(({ state, days, lastVisitAt }) => ({
        subscriptionId: state.id,
        client: { ...state.client, phone: phones.get(state.clientId) ?? null },
        clubName: currentTerm(state, today).club.name,
        lastVisitAt,
        daysAway: days,
      })),
      total: all.length,
      page,
      limit,
    };
  }

  private openStates(companyId: string): Promise<ClubState[]> {
    return this.prisma.clubSubscription.findMany({
      where: { companyId, endedAt: null },
      include: clubStateInclude,
    });
  }

  private countByStatus(
    states: ClubState[],
    today: Date,
  ): Record<OpenStatus, number> {
    const counts = {
      ACTIVE: 0,
      LATE: 0,
      SUSPENDED: 0,
      AWAITING_PAYMENT: 0,
      ENDING: 0,
    };
    for (const state of states) {
      counts[statusOf(state, today) as OpenStatus] += 1;
    }
    return counts;
  }

  private async periodNumbers(
    companyId: string,
    period: Period,
    timeZone: string,
  ) {
    const between = { gte: period.start, lt: period.end };
    // Início e meses da assinatura são datas de calendário, não instantes.
    const firstDay = localDateOf(period.start, timeZone);
    const lastDay = localDateOf(new Date(period.end.getTime() - 1), timeZone);

    const [newSubscribers, cancelled, received, visits, using] =
      await Promise.all([
        // Sem nenhum mês aberto, a pessoa ainda não começou a usar.
        this.prisma.clubSubscription.count({
          where: {
            companyId,
            startDate: { gte: firstDay, lte: lastDay },
            cycles: { some: {} },
          },
        }),
        this.prisma.clubSubscription.count({
          where: { companyId, cancelledAt: between },
        }),
        this.prisma.payment.aggregate({
          where: {
            companyId,
            clubSubscriptionId: { not: null },
            status: PaymentStatus.PAID,
            paidAt: between,
            deletedAt: null,
          },
          _sum: { amount: true },
        }),
        this.prisma.clubUsage.count({
          where: {
            appointment: {
              companyId,
              status: AppointmentStatus.COMPLETED,
              startAt: between,
            },
          },
        }),
        this.prisma.clubSubscription.count({
          where: {
            companyId,
            cycles: {
              some: { startDate: { lte: lastDay }, endDate: { gte: firstDay } },
            },
          },
        }),
      ]);
    return {
      newSubscribers,
      cancelled,
      received: received._sum.amount?.toFixed(2) ?? "0.00",
      visits,
      visitsPerSubscriber: averageVisits(visits, using),
    };
  }

  // Inclui o que ficou devendo quem já saiu: a dívida continua.
  private async openPayments(companyId: string, today: Date) {
    const pending = {
      companyId,
      clubSubscriptionId: { not: null },
      status: PaymentStatus.PENDING,
      deletedAt: null,
    };
    const sum = { _sum: { amount: true }, _count: true } as const;
    const [receivable, overdue] = await Promise.all([
      this.prisma.payment.aggregate({
        // O adiantado que espera a baixa não tem vencimento.
        where: {
          ...pending,
          OR: [{ dueDate: null }, { dueDate: { gte: today } }],
        },
        ...sum,
      }),
      this.prisma.payment.aggregate({
        where: { ...pending, dueDate: { lt: today } },
        ...sum,
      }),
    ]);
    const total = ({ _sum, _count }: typeof receivable) => ({
      count: _count,
      amount: _sum.amount?.toFixed(2) ?? "0.00",
    });
    return { receivable: total(receivable), overdue: total(overdue) };
  }

  private async usage(companyId: string, today: Date, timeZone: string) {
    const from = addDays(today, 1 - USAGE_WINDOW_DAYS);
    const midnight = (date: Date) =>
      zonedToUtc(
        {
          year: date.getUTCFullYear(),
          month: date.getUTCMonth() + 1,
          day: date.getUTCDate(),
          hours: 0,
          minutes: 0,
        },
        timeZone,
      );
    const [cycles, usages] = await Promise.all([
      this.prisma.clubCycle.findMany({
        where: {
          subscription: { companyId },
          startDate: { lte: today },
          endDate: { gte: from },
        },
        select: {
          subscriptionId: true,
          startDate: true,
          payment: { select: { status: true } },
          term: {
            select: {
              billing: true,
              monthlyPrice: true,
              club: clubSelect,
              payment: { select: { status: true } },
            },
          },
        },
      }),
      this.prisma.clubUsage.findMany({
        where: {
          appointment: {
            companyId,
            status: AppointmentStatus.COMPLETED,
            startAt: { gte: midnight(from), lt: midnight(addDays(today, 1)) },
          },
        },
        select: {
          benefit: { select: { term: { select: { club: clubSelect } } } },
          subscription: {
            select: {
              terms: {
                select: { validFrom: true, club: clubSelect },
                orderBy: { validFrom: "asc" },
              },
            },
          },
          appointment: {
            select: {
              startAt: true,
              service: { select: { price: true } },
              commission: { select: { amount: true } },
            },
          },
        },
      }),
    ]);
    return {
      from: toDateKey(from),
      to: toDateKey(today),
      clubs: summarizeUsage(
        cycles.map(({ subscriptionId, startDate, payment, term }) => ({
          subscriptionId,
          startDate,
          club: term.club,
          monthlyPrice: term.monthlyPrice,
          // No adiantado, a baixa é a do prazo inteiro.
          isPaid:
            (term.billing === "UPFRONT" ? term.payment : payment)?.status ===
            PaymentStatus.PAID,
        })),
        usages.map(({ benefit, subscription: { terms }, appointment }) => ({
          // O liberado não tem benefício: vale o clube do dia.
          club:
            benefit?.term.club ??
            (
              termOn(terms, localDateOf(appointment.startAt, timeZone)) ??
              terms[0]
            ).club,
          price: appointment.service.price,
          commission: appointment.commission?.amount ?? null,
        })),
      ),
    };
  }

  private async awayFrom(
    states: ClubState[],
    companyId: string,
    timeZone: string,
    now: Date,
  ) {
    const today = localDateOf(now, timeZone);
    const inUse = states.filter((state) =>
      IN_USE_STATUSES.includes(statusOf(state, today)),
    );
    if (inUse.length === 0) return [];
    const clientId = { in: inUse.map((state) => state.clientId) };
    const [visits, upcoming] = await Promise.all([
      // Qualquer atendimento conta: quem veio pagando à parte não sumiu.
      this.prisma.appointment.groupBy({
        by: ["clientId"],
        where: { companyId, clientId, status: AppointmentStatus.COMPLETED },
        _max: { startAt: true },
      }),
      this.prisma.appointment.findMany({
        where: {
          companyId,
          clientId,
          status: {
            in: [
              AppointmentStatus.SCHEDULED,
              AppointmentStatus.CONFIRMED,
              AppointmentStatus.IN_PROGRESS,
            ],
          },
          endAt: { gte: now },
        },
        distinct: ["clientId"],
        select: { clientId: true },
      }),
    ]);
    const lastVisits = new Map(
      visits.map((row) => [row.clientId, row._max.startAt]),
    );
    const withUpcoming = new Set(upcoming.map((row) => row.clientId));

    return inUse
      .flatMap((state) => {
        const lastVisitAt = lastVisits.get(state.clientId) ?? null;
        const days = daysAway(
          {
            startDate: state.startDate,
            lastVisit: lastVisitAt && localDateOf(lastVisitAt, timeZone),
            hasUpcoming: withUpcoming.has(state.clientId),
          },
          today,
        );
        return days === null ? [] : [{ state, days, lastVisitAt }];
      })
      .sort(
        (a, b) =>
          b.days - a.days ||
          a.state.client.name.localeCompare(b.state.client.name),
      );
  }
}
