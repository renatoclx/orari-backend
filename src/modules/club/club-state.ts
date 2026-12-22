import type { Prisma } from "../../../generated/prisma/client";
import { PaymentStatus } from "../../../generated/prisma/enums";
import { localDateOf } from "../../common/time/time-zone";

/** Tolerância de atraso de quem nunca mexeu na configuração. */
export const DEFAULT_TOLERANCE_DAYS = 5;

const paymentSelect = {
  select: {
    id: true,
    amount: true,
    status: true,
    dueDate: true,
    paidAt: true,
    updatedAt: true,
  },
} satisfies Prisma.PaymentDefaultArgs;

/** Tudo o que decide a situação, o saldo e a renovação de uma assinatura. */
export const clubStateInclude = {
  client: { select: { id: true, name: true, photoUrl: true } },
  company: {
    select: {
      timezone: true,
      clubSettings: { select: { toleranceDays: true } },
    },
  },
  terms: {
    include: {
      club: { select: { id: true, name: true } },
      payment: paymentSelect,
      benefits: {
        include: {
          services: {
            select: { service: { select: { id: true, name: true } } },
          },
        },
        orderBy: { position: "asc" },
      },
    },
    orderBy: { validFrom: "asc" },
  },
  cycles: {
    include: { payment: paymentSelect },
    orderBy: { startDate: "asc" },
  },
  // Só o que gasta saldo: cancelado e falta devolvida não contam.
  usages: {
    where: {
      benefitId: { not: null },
      returnedAt: null,
      appointment: { status: { not: "CANCELLED" } },
    },
    select: {
      appointmentId: true,
      benefitId: true,
      periodStart: true,
      appointment: { select: { status: true } },
    },
  },
} satisfies Prisma.ClubSubscriptionInclude;

export type ClubState = Prisma.ClubSubscriptionGetPayload<{
  include: typeof clubStateInclude;
}>;
export type ClubTermState = ClubState["terms"][number];
export type ClubCycleState = ClubState["cycles"][number];

export const toleranceOf = (state: Pick<ClubState, "company">): number =>
  state.company.clubSettings?.toleranceDays ?? DEFAULT_TOLERANCE_DAYS;

export const todayOf = (state: Pick<ClubState, "company">, now: Date): Date =>
  localDateOf(now, state.company.timezone);

/** Regras em vigor na data: a última versão que já começou. */
export function termOn<T extends { validFrom: Date }>(
  terms: T[],
  date: Date,
): T | undefined {
  return terms.filter((term) => term.validFrom <= date).at(-1);
}

/** Regras de hoje; antes de a assinatura começar, as da entrada. */
export const currentTerm = (state: ClubState, today: Date): ClubTermState =>
  termOn(state.terms, today) ?? state.terms[0];

export const cyclesOf = (state: ClubState, termId: string): ClubCycleState[] =>
  state.cycles.filter((cycle) => cycle.termId === termId);

export const cycleOn = (
  state: ClubState,
  date: Date,
): ClubCycleState | undefined =>
  state.cycles.find(
    (cycle) => cycle.startDate <= date && date <= cycle.endDate,
  );

/** O adiantado só vale com o pagamento do prazo recebido. */
export const isUpfrontUnpaid = (
  term: Pick<ClubTermState, "billing" | "payment">,
): boolean =>
  term.billing === "UPFRONT" && term.payment?.status !== PaymentStatus.PAID;

/** Troca marcada: uma versão futura que ainda não gerou nenhum mês. */
export function pendingTerm(
  state: ClubState,
  today: Date,
): ClubTermState | undefined {
  const last = state.terms.at(-1);
  return last &&
    state.terms.length > 1 &&
    last.validFrom > today &&
    cyclesOf(state, last.id).length === 0
    ? last
    : undefined;
}

/** Mensalidades pendentes, da mais antiga para a mais nova. */
export const openMonthly = (state: ClubState) =>
  state.cycles.flatMap(({ payment }) =>
    payment?.status === PaymentStatus.PENDING && payment.dueDate
      ? [{ ...payment, dueDate: payment.dueDate }]
      : [],
  );
