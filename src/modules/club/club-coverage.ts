import type { WeekDay } from "../../../generated/prisma/enums";
import { type MonthRange, monthOf, weekOf } from "./club.calculations";
import {
  type ClubState,
  type ClubTermState,
  cycleOn,
  cyclesOf,
  isUpfrontUnpaid,
  termOn,
} from "./club-state";
import { suspendedSince } from "./club-status";

/** Por que o atendimento não entra no clube. */
export type ClubRefusal =
  "NOT_STARTED" | "ENDED" | "SUSPENDED" | "DAY" | "SERVICE" | "NO_BALANCE";

type Benefit = ClubTermState["benefits"][number];

export type Coverage =
  | {
      covered: true;
      benefit: Benefit;
      periodStart: Date;
      commissionPercent: ClubTermState["commissionPercent"];
    }
  | { covered: false; reason: ClubRefusal; benefit: Benefit | null };

/** O que a decisão precisa: a assinatura, ou uma simulação dela. */
export type CoverageState = Pick<
  ClubState,
  | "startDate"
  | "endDate"
  | "endedAt"
  | "cancelledAt"
  | "anchorDate"
  | "terms"
  | "cycles"
  | "usages"
  | "company"
>;

const WEEK_DAYS: WeekDay[] = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
];

/** Semana ou mês da assinatura em que o saldo do benefício conta. */
export function periodOfBenefit(
  state: CoverageState,
  benefit: Pick<Benefit, "period">,
  date: Date,
): MonthRange {
  if (benefit.period === "WEEK") return weekOf(date);
  // O mês já aberto manda (pode ter sido encurtado numa troca); os seguintes
  // saem da conta.
  return cycleOn(state as ClubState, date) ?? monthOf(state.anchorDate, date);
}

const spentOf = (state: CoverageState, benefitId: string, start: Date) =>
  state.usages.filter(
    (usage) =>
      usage.benefitId === benefitId &&
      usage.periodStart?.getTime() === start.getTime(),
  );

export interface BenefitBalance {
  benefitId: string;
  label: string;
  /** Vazio = à vontade. */
  quantity: number | null;
  used: number;
  scheduled: number;
  remaining: number | null;
  period: Benefit["period"];
  periodEnd: Date;
}

export const benefitLabel = (benefit: Benefit): string =>
  benefit.allServices
    ? "Todos os serviços"
    : benefit.services.map(({ service }) => service.name).join(", ");

export function balanceOf(
  state: CoverageState,
  benefit: Benefit,
  date: Date,
): BenefitBalance {
  const period = periodOfBenefit(state, benefit, date);
  const spent = spentOf(state, benefit.id, period.startDate);
  const scheduled = spent.filter(({ appointment }) =>
    ["SCHEDULED", "CONFIRMED"].includes(appointment.status),
  ).length;
  return {
    benefitId: benefit.id,
    label: benefitLabel(benefit),
    quantity: benefit.quantity,
    used: spent.length - scheduled,
    scheduled,
    remaining:
      benefit.quantity === null
        ? null
        : Math.max(0, benefit.quantity - spent.length),
    period: benefit.period,
    periodEnd: period.endDate,
  };
}

/**
 * A única decisão de cobertura do Orari: o clube cobre este serviço nesta data?
 * Olha sempre as regras e o saldo do dia do atendimento, não os de hoje.
 *
 * `ignorePayment` é para o que já estava marcado: a suspensão não derruba a
 * agenda, e o adiantado recém-assinado aceita os horários antes da baixa.
 */
export function coverageOf(
  state: CoverageState,
  { serviceId, date, today }: { serviceId: string; date: Date; today: Date },
  { ignorePayment = false } = {},
): Coverage {
  const refuse = (reason: ClubRefusal, benefit: Benefit | null = null) => ({
    covered: false as const,
    reason,
    benefit,
  });

  if (state.endedAt) return refuse("ENDED");
  const term = termOn(state.terms, date);
  if (!term || date < state.startDate) return refuse("NOT_STARTED");
  if (state.cancelledAt && state.endDate && date > state.endDate) {
    return refuse("ENDED");
  }
  if (term.billing === "UPFRONT") {
    if (isUpfrontUnpaid(term) && !ignorePayment) return refuse("NOT_STARTED");
    const lastDay = cyclesOf(state as ClubState, term.id).at(-1)?.endDate;
    if (lastDay && date > lastDay) return refuse("ENDED");
  }
  if (!ignorePayment && suspendedSince(state as ClubState, today)) {
    return refuse("SUSPENDED");
  }
  if (!term.weekDays.includes(WEEK_DAYS[date.getUTCDay()])) {
    return refuse("DAY");
  }

  // Serviço em mais de um benefício: primeiro o à vontade (não gasta), depois
  // o do próprio serviço, e por fim o de "todos os serviços".
  const candidates = term.benefits
    .filter(
      (benefit) =>
        benefit.allServices ||
        benefit.services.some(({ service }) => service.id === serviceId),
    )
    .sort(
      (a, b) =>
        Number(a.quantity !== null) - Number(b.quantity !== null) ||
        Number(a.allServices) - Number(b.allServices),
    );
  if (candidates.length === 0) return refuse("SERVICE");

  const benefit = candidates.find(
    (item) => balanceOf(state, item, date).remaining !== 0,
  );
  if (!benefit) return refuse("NO_BALANCE", candidates[0]);
  return {
    covered: true,
    benefit,
    periodStart: periodOfBenefit(state, benefit, date).startDate,
    commissionPercent: term.commissionPercent,
  };
}
