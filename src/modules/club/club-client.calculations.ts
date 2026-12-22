import { localDateOf } from "../../common/time/time-zone";

const DAY_MS = 86_400_000;

/** Meses mostrados no gráfico de frequência, com o atual. */
export const ATTENDANCE_MONTHS = 6;

export interface MonthVisits {
  /** AAAA-MM. */
  month: string;
  visits: number;
}

/**
 * De quantos em quantos dias o cliente vem. Dois serviços no mesmo dia são uma
 * visita só; com menos de dois dias não há intervalo.
 */
export function averageIntervalDays(
  visits: Date[],
  timeZone: string,
): number | null {
  const days = [
    ...new Set(visits.map((visit) => localDateOf(visit, timeZone).getTime())),
  ].sort((a, b) => a - b);
  if (days.length < 2) return null;
  // Os intervalos do meio se cancelam: basta a primeira e a última visita.
  return Math.round((days.at(-1)! - days[0]) / (days.length - 1) / DAY_MS);
}

/** Visitas dos últimos meses do calendário, inclusive os zerados. */
export function visitsByMonth(
  visits: Date[],
  timeZone: string,
  now: Date,
): MonthVisits[] {
  const today = localDateOf(now, timeZone);
  const months = Array.from({ length: ATTENDANCE_MONTHS }, (_, index) =>
    monthKey(
      new Date(
        Date.UTC(
          today.getUTCFullYear(),
          today.getUTCMonth() - (ATTENDANCE_MONTHS - 1 - index),
          1,
        ),
      ),
    ),
  );
  const counts = new Map(months.map((month) => [month, 0]));
  for (const visit of visits) {
    const month = monthKey(localDateOf(visit, timeZone));
    const count = counts.get(month);
    if (count !== undefined) counts.set(month, count + 1);
  }
  return [...counts].map(([month, count]) => ({ month, visits: count }));
}

const monthKey = (date: Date): string => date.toISOString().slice(0, 7);
