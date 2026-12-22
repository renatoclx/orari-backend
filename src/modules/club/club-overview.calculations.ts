import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import type { ClubSubscriptionStatus } from "./club-status";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Janela do uso por clube e de quem está sumindo, em dias. */
export const USAGE_WINDOW_DAYS = 30;

/** Situações em que o cliente pode usar o clube hoje. */
export const IN_USE_STATUSES: ClubSubscriptionStatus[] = [
  "ACTIVE",
  "LATE",
  "ENDING",
];

export const daysBetween = (from: Date, to: Date): number =>
  Math.round((to.getTime() - from.getTime()) / DAY_MS);

/** Um mês de assinatura que encosta na janela. */
export interface UsageCycle {
  subscriptionId: string;
  club: { id: string; name: string };
  startDate: Date;
  monthlyPrice: Decimal;
  isPaid: boolean;
}

/** Um atendimento concluído pelo clube na janela. */
export interface UsageVisit {
  club: { id: string; name: string };
  /** Vazio = serviço sem preço. */
  price: Decimal | null;
  commission: Decimal | null;
}

export interface ClubUsageSummary {
  clubId: string;
  clubName: string;
  subscribers: number;
  paid: string;
  visits: number;
  regularValue: string;
  visitsWithoutPrice: number;
  commissions: string;
  commissionsAbovePaid: boolean;
}

/**
 * O que cada clube recebeu e o que as visitas custariam avulsas.
 *
 * Conta UM mês pago por assinante, mesmo que dois meses dele encostem na
 * janela: 30 dias de visitas contra a mensalidade de um mês. No adiantado, é o
 * preço por mês, não o prazo inteiro.
 */
export function summarizeUsage(
  cycles: UsageCycle[],
  visits: UsageVisit[],
): ClubUsageSummary[] {
  const clubs = new Map<
    string,
    {
      name: string;
      subscribers: Set<string>;
      paid: Map<string, UsageCycle>;
      visits: number;
      visitsWithoutPrice: number;
      regularValue: Decimal;
      commissions: Decimal;
    }
  >();
  const clubOf = ({ id, name }: UsageCycle["club"]) => {
    const found = clubs.get(id) ?? {
      name,
      subscribers: new Set<string>(),
      paid: new Map<string, UsageCycle>(),
      visits: 0,
      visitsWithoutPrice: 0,
      regularValue: new Decimal(0),
      commissions: new Decimal(0),
    };
    clubs.set(id, found);
    return found;
  };

  for (const cycle of cycles) {
    const club = clubOf(cycle.club);
    club.subscribers.add(cycle.subscriptionId);
    const latest = club.paid.get(cycle.subscriptionId);
    if (cycle.isPaid && (!latest || latest.startDate < cycle.startDate)) {
      club.paid.set(cycle.subscriptionId, cycle);
    }
  }
  for (const visit of visits) {
    const club = clubOf(visit.club);
    club.visits += 1;
    if (visit.price) club.regularValue = club.regularValue.plus(visit.price);
    else club.visitsWithoutPrice += 1;
    if (visit.commission) {
      club.commissions = club.commissions.plus(visit.commission);
    }
  }

  return [...clubs]
    .map(([clubId, club]) => ({
      ...club,
      clubId,
      total: [...club.paid.values()].reduce(
        (sum, cycle) => sum.plus(cycle.monthlyPrice),
        new Decimal(0),
      ),
    }))
    .sort(
      (a, b) =>
        b.regularValue.comparedTo(a.regularValue) ||
        b.visits - a.visits ||
        a.name.localeCompare(b.name),
    )
    .map((club) => ({
      clubId: club.clubId,
      clubName: club.name,
      subscribers: club.subscribers.size,
      paid: club.total.toFixed(2),
      visits: club.visits,
      regularValue: club.regularValue.toFixed(2),
      visitsWithoutPrice: club.visitsWithoutPrice,
      commissions: club.commissions.toFixed(2),
      commissionsAbovePaid: club.commissions.greaterThan(club.total),
    }));
}

/** Média de visitas com uma casa; nula sem ninguém para dividir. */
export const averageVisits = (
  visits: number,
  subscribers: number,
): number | null =>
  subscribers === 0 ? null : Math.round((visits / subscribers) * 10) / 10;

export interface AwayCandidate {
  startDate: Date;
  /** Dia da última visita, no calendário da empresa. */
  lastVisit: Date | null;
  hasUpcoming: boolean;
}

/**
 * Há quantos dias o assinante não aparece, ou null se ele não está sumindo:
 * entrou há pouco, veio há menos de 30 dias ou já tem horário marcado.
 */
export function daysAway(
  { startDate, lastVisit, hasUpcoming }: AwayCandidate,
  today: Date,
): number | null {
  if (hasUpcoming || daysBetween(startDate, today) < USAGE_WINDOW_DAYS) {
    return null;
  }
  const days = daysBetween(lastVisit ?? startDate, today);
  return days >= USAGE_WINDOW_DAYS ? days : null;
}
