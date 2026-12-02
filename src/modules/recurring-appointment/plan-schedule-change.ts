import { WEEK_DAY_BY_INDEX } from "../../common/time/time-of-day";
import { toZonedParts, weekDayIndexOf } from "../../common/time/time-zone";

// Contas da mudança de agenda de um plano (dias fixos ↔ a combinar), sem banco.

type DayRef = { weekDay: string; startTime: string };

/** O mesmo dia da agenda: dia da semana e horário de início. */
export function sameDay(a: DayRef, b: DayRef): boolean {
  return a.weekDay === b.weekDay && a.startTime === b.startTime;
}

/**
 * A aula (instante de início) cai num destes dias da agenda, no relógio da
 * empresa? Compara o dia da semana e o horário "HH:MM".
 */
export function occursOn(
  startAt: Date,
  timeZone: string,
  days: DayRef[],
): boolean {
  const parts = toZonedParts(startAt, timeZone);
  const weekDay = WEEK_DAY_BY_INDEX[weekDayIndexOf(parts)];
  const startTime = `${String(parts.hours).padStart(2, "0")}:${String(parts.minutes).padStart(2, "0")}`;
  return days.some((day) => sameDay(day, { weekDay, startTime }));
}

/** Dia anterior de uma data de calendário (UTC 00:00). */
export function previousDay(date: Date): Date {
  return new Date(date.getTime() - 86_400_000);
}

/** A data mais tardia entre duas datas de calendário. */
export function laterDay(a: Date, b: Date): Date {
  return a > b ? a : b;
}
