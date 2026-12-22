import { Injectable } from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import {
  AppointmentStatus,
  type ClubBilling,
  type PaymentStatus,
} from "../../../generated/prisma/enums";
import type { PaginationQueryDto } from "../../common/dto/pagination-query.dto";
import type { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { PrismaService } from "../../prisma/prisma.service";
import { CompanyService } from "../company/company.service";
import { PeopleService } from "../people/people.service";
import { toDateKey } from "./club.calculations";
import {
  averageIntervalDays,
  type MonthVisits,
  visitsByMonth,
} from "./club-client.calculations";
import { ClubSubscriptionService } from "./club-subscription.service";

export interface ClientClub {
  /** A mais recente; null para quem nunca assinou. */
  subscription: Awaited<ReturnType<ClubSubscriptionService["findOne"]>> | null;
  attendance: {
    visits: number;
    noShows: number;
    released: number;
    averageIntervalDays: number | null;
    lastVisitAt: Date | null;
    byMonth: MonthVisits[];
  };
}

export interface ClientClubVisit {
  appointmentId: string;
  startAt: Date;
  status: AppointmentStatus;
  service: { id: string; name: string };
  professional: { id: string; name: string };
  /** Quem liberou sem cobrar, fora das regras do clube. */
  releasedBy: { id: string; name: string } | null;
  returnedAt: Date | null;
}

export interface ClientClubPayment {
  id: string;
  clubName: string;
  billing: ClubBilling;
  months: number;
  amount: string;
  status: PaymentStatus;
  dueDate: string | null;
  paidAt: Date | null;
  periodStart: string | null;
  periodEnd: string | null;
}

const idName = { select: { id: true, name: true } } as const;

const termSelect = {
  select: {
    billing: true,
    months: true,
    club: { select: { name: true } },
  },
} satisfies Prisma.ClubTermDefaultArgs;

/** O Clube no histórico do cliente. Só leitura. */
@Injectable()
export class ClubClientService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly companyService: CompanyService,
    private readonly peopleService: PeopleService,
    private readonly subscriptionService: ClubSubscriptionService,
  ) {}

  async summary(
    clientId: string,
    companyId: string,
    now = new Date(),
  ): Promise<ClientClub> {
    await this.ensureClient(clientId, companyId);
    const [timeZone, latest, usages] = await Promise.all([
      this.companyService.getTimeZone(companyId),
      this.prisma.clubSubscription.findFirst({
        where: { companyId, clientId },
        // Só uma pode estar aberta: ela vem antes das encerradas.
        orderBy: [
          { endedAt: { sort: "desc", nulls: "first" } },
          { createdAt: "desc" },
        ],
        select: { id: true },
      }),
      this.prisma.clubUsage.findMany({
        where: {
          subscription: { companyId, clientId },
          appointment: {
            status: {
              in: [AppointmentStatus.COMPLETED, AppointmentStatus.NO_SHOW],
            },
          },
        },
        select: {
          releasedById: true,
          appointment: { select: { startAt: true, status: true } },
        },
      }),
    ]);

    const completed = usages.filter(
      ({ appointment }) => appointment.status === AppointmentStatus.COMPLETED,
    );
    const visits = completed
      .map(({ appointment }) => appointment.startAt)
      .sort((a, b) => a.getTime() - b.getTime());
    return {
      subscription: latest
        ? await this.subscriptionService.findOne(latest.id, companyId, now)
        : null,
      attendance: {
        visits: visits.length,
        noShows: usages.length - completed.length,
        released: completed.filter(({ releasedById }) => releasedById).length,
        averageIntervalDays: averageIntervalDays(visits, timeZone),
        lastVisitAt: visits.at(-1) ?? null,
        byMonth: visitsByMonth(visits, timeZone, now),
      },
    };
  }

  /** O que foi marcado pelo clube; o cancelado devolveu o crédito e não entra. */
  async visits(
    clientId: string,
    { page, limit }: PaginationQueryDto,
    companyId: string,
  ): Promise<PaginatedResult<ClientClubVisit>> {
    await this.ensureClient(clientId, companyId);
    const where = {
      subscription: { companyId, clientId },
      appointment: { status: { not: AppointmentStatus.CANCELLED } },
    } satisfies Prisma.ClubUsageWhereInput;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.clubUsage.findMany({
        where,
        select: {
          appointmentId: true,
          returnedAt: true,
          releasedBy: idName,
          appointment: {
            select: {
              startAt: true,
              status: true,
              service: idName,
              professional: idName,
            },
          },
        },
        orderBy: [{ appointment: { startAt: "desc" } }, { id: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.clubUsage.count({ where }),
    ]);
    return {
      items: rows.map(
        ({ appointmentId, appointment, releasedBy, returnedAt }) => ({
          appointmentId,
          ...appointment,
          releasedBy,
          returnedAt,
        }),
      ),
      total,
      page,
      limit,
    };
  }

  async payments(
    clientId: string,
    { page, limit }: PaginationQueryDto,
    companyId: string,
  ): Promise<PaginatedResult<ClientClubPayment>> {
    await this.ensureClient(clientId, companyId);
    const where = {
      companyId,
      deletedAt: null,
      clubSubscription: { clientId },
      // Ligado a um mês, ou ao adiantado que ainda não começou.
      OR: [{ clubCycles: { some: {} } }, { clubTerm: { isNot: null } }],
    } satisfies Prisma.PaymentWhereInput;
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.payment.findMany({
        where,
        select: {
          id: true,
          amount: true,
          status: true,
          dueDate: true,
          paidAt: true,
          clubTerm: termSelect,
          clubCycles: {
            select: { startDate: true, endDate: true, term: termSelect },
            orderBy: { startDate: "asc" },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.payment.count({ where }),
    ]);
    return {
      items: rows.map((row) => {
        const { clubTerm, clubCycles, amount, dueDate, ...payment } = row;
        // O filtro garante um dos dois.
        const term = (clubCycles.at(0)?.term ?? clubTerm)!;
        // O adiantado cobre vários meses: do primeiro ao último.
        const start = clubCycles.at(0)?.startDate;
        const end = clubCycles.at(-1)?.endDate;
        return {
          ...payment,
          clubName: term.club.name,
          billing: term.billing,
          months: term.months,
          amount: amount.toFixed(2),
          dueDate: dueDate && toDateKey(dueDate),
          periodStart: start ? toDateKey(start) : null,
          periodEnd: end ? toDateKey(end) : null,
        };
      }),
      total,
      page,
      limit,
    };
  }

  // findDetail aceita o inativo, cujo histórico continua disponível.
  private async ensureClient(id: string, companyId: string): Promise<void> {
    await this.peopleService.findDetail(id, companyId);
  }
}
