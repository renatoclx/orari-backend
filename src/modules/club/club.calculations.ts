import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";

/**
 * Contas do Clube, sem banco: calendário do mês da assinatura e devolução.
 * Datas são "puras" (colunas `date`, UTC 00:00); valores usam Decimal.
 */

const DAY_MS = 86_400_000;

export const addDays = (date: Date, days: number): Date =>
  new Date(date.getTime() + days * DAY_MS);

export const toDateKey = (date: Date): string =>
  date.toISOString().slice(0, 10);

/**
 * Início do mês `index` da assinatura (0 = a própria âncora). O dia da entrada
 * é preservado: se não existe no mês, vale o último dia dele, sem "puxar" os
 * seguintes (31/01 → 28/02 → 31/03).
 */
export function monthStart(anchor: Date, index: number): Date {
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth() + index;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(year, month, Math.min(anchor.getUTCDate(), lastDay)),
  );
}

/** Qual mês da assinatura contém a data. */
export function monthIndexOf(anchor: Date, date: Date): number {
  const months =
    (date.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
    date.getUTCMonth() -
    anchor.getUTCMonth();
  return monthStart(anchor, months) > date ? months - 1 : months;
}

export interface MonthRange {
  startDate: Date;
  endDate: Date;
}

/** O mês da assinatura que contém a data (os dois dias incluídos). */
export function monthOf(anchor: Date, date: Date): MonthRange {
  const index = monthIndexOf(anchor, date);
  return {
    startDate: monthStart(anchor, index),
    endDate: addDays(monthStart(anchor, index + 1), -1),
  };
}

/**
 * Âncora para um mês que começa em `start`: continua a mesma se a data já é um
 * dia de renovação; senão, o dia da renovação passa a ser o de `start`.
 */
export function anchorFor(anchor: Date, start: Date): Date {
  const onGrid =
    monthStart(anchor, monthIndexOf(anchor, start)).getTime() ===
    start.getTime();
  return onGrid ? anchor : start;
}

/** Os `count` meses seguidos a partir de `start`. */
export function monthsFrom(
  anchor: Date,
  start: Date,
  count: number,
): MonthRange[] {
  const base = anchorFor(anchor, start);
  const first = monthIndexOf(base, start);
  return Array.from({ length: count }, (_, offset) => ({
    startDate: monthStart(base, first + offset),
    endDate: addDays(monthStart(base, first + offset + 1), -1),
  }));
}

/** Semana de segunda a domingo que contém a data. */
export function weekOf(date: Date): MonthRange {
  const startDate = addDays(date, -((date.getUTCDay() + 6) % 7));
  return { startDate, endDate: addDays(startDate, 6) };
}

/**
 * Devolução sugerida ao cancelar o adiantado: o que foi pago menos os meses já
 * começados, cobrados pelo preço do mensal (sem o desconto do prazo). Nunca é
 * negativa. Ex.: 1.800 − 3 × 170 = 1.290.
 */
export function suggestedRefund(
  paid: Decimal,
  monthsUsed: number,
  fullMonthlyPrice: Decimal,
): Decimal {
  return Decimal.max(0, paid.minus(fullMonthlyPrice.times(monthsUsed)));
}
