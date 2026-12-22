import type { Prisma } from "../../../generated/prisma/client";
import { addDays } from "./club.calculations";
import {
  type ClubState,
  currentTerm,
  isUpfrontUnpaid,
  openMonthly,
  toleranceOf,
} from "./club-state";

export const CLUB_SUBSCRIPTION_STATUSES = [
  "ACTIVE",
  // Mensalidade vencida, ainda na tolerância.
  "LATE",
  "SUSPENDED",
  // Adiantado esperando a baixa.
  "AWAITING_PAYMENT",
  // Cancelada, ainda em uso até o último dia.
  "ENDING",
  "ENDED",
] as const;
export type ClubSubscriptionStatus =
  (typeof CLUB_SUBSCRIPTION_STATUSES)[number];

// Suspensa há tantos dias: o painel sugere cancelar.
const SUGGEST_CANCEL_DAYS = 30;

/**
 * Dia em que a assinatura ficou suspensa, ou null. A suspensão é derivada da
 * mensalidade em aberto, e não gravada: a baixa reativa na hora.
 */
export function suspendedSince(state: ClubState, today: Date): Date | null {
  const oldest = openMonthly(state)
    .map((payment) => payment.dueDate)
    .sort((a, b) => a.getTime() - b.getTime())
    .at(0);
  if (!oldest) return null;
  const since = addDays(oldest, toleranceOf(state) + 1);
  return since <= today ? since : null;
}

export const suggestsCancel = (since: Date | null, today: Date): boolean =>
  since !== null && addDays(since, SUGGEST_CANCEL_DAYS) <= today;

/** Precisa concordar com `statusWhere`, que faz a mesma pergunta ao banco. */
export function statusOf(
  state: ClubState,
  today: Date,
): ClubSubscriptionStatus {
  if (state.endedAt) return "ENDED";
  if (state.cancelledAt) return "ENDING";
  if (isUpfrontUnpaid(currentTerm(state, today))) return "AWAITING_PAYMENT";
  if (suspendedSince(state, today)) return "SUSPENDED";
  return openMonthly(state).some((payment) => payment.dueDate < today)
    ? "LATE"
    : "ACTIVE";
}

/** Filtro da listagem por situação. */
export function statusWhere(
  status: ClubSubscriptionStatus,
  today: Date,
  toleranceDays: number,
): Prisma.ClubSubscriptionWhereInput {
  if (status === "ENDED") return { endedAt: { not: null } };
  if (status === "ENDING") return { endedAt: null, cancelledAt: { not: null } };

  const running = { endedAt: null, cancelledAt: null };
  const dueBefore = (date: Date): Prisma.ClubSubscriptionWhereInput => ({
    payments: {
      some: {
        status: "PENDING",
        deletedAt: null,
        dueDate: { lt: date },
        clubCycles: { some: {} },
      },
    },
  });
  const suspended = dueBefore(addDays(today, -toleranceDays));
  const late = dueBefore(today);
  // Depois de um adiantado não pago só há outra versão se ele foi substituído
  // (e aí ele é apagado); por isso basta existir um já valendo e sem baixa.
  const unpaidUpfront: Prisma.ClubTermWhereInput = {
    billing: "UPFRONT",
    payment: { status: { not: "PAID" } },
  };
  const awaiting: Prisma.ClubSubscriptionWhereInput = {
    OR: [
      { terms: { some: { ...unpaidUpfront, validFrom: { lte: today } } } },
      { cycles: { none: {} }, terms: { some: unpaidUpfront } },
    ],
  };

  switch (status) {
    case "AWAITING_PAYMENT":
      return { ...running, AND: [awaiting] };
    case "SUSPENDED":
      return { ...running, AND: [suspended], NOT: [awaiting] };
    case "LATE":
      return { ...running, AND: [late], NOT: [awaiting, suspended] };
    default:
      return { ...running, NOT: [awaiting, late] };
  }
}
