import {
  WEEK_DAY_BY_INDEX,
  formatMinutes,
} from "../../common/time/time-of-day";
import {
  toZonedParts,
  weekDayIndexOf,
  zonedToUtc,
} from "../../common/time/time-zone";
import type { WeekDay } from "../../../generated/prisma/enums";
import { isBeforeOrSameDay, toDateParts } from "./recurrence-occurrences";

type Day = { weekDay: WeekDay; startTime: string };

// Segunda é o primeiro dia da semana na troca (0 = segunda … 6 = domingo).
const mondayFirst = (weekDay: WeekDay) =>
  (WEEK_DAY_BY_INDEX.indexOf(weekDay) + 6) % 7;

/** Dias em ordem: semana a partir da segunda e, no mesmo dia, pelo horário. */
export function sortDays<T extends Day>(days: T[]): T[] {
  return [...days].sort(
    (a, b) =>
      mondayFirst(a.weekDay) - mondayFirst(b.weekDay) ||
      a.startTime.localeCompare(b.startTime),
  );
}

export interface ClassChangePlan {
  /** Aulas que vão para o dia novo da mesma semana. */
  moves: { appointmentId: string; startAt: Date }[];
  /** Aulas cujo dia novo já passou ou fica fora do período: são canceladas. */
  drops: string[];
}

/**
 * Pares dia antigo → dia novo. O dia que continua (mesmo dia da semana e
 * horário) fica com ele mesmo; os demais se casam na ordem da semana (o 1º
 * antigo que sobrou vai para o 1º novo que sobrou, e assim por diante).
 */
export function pairDays(
  oldDays: Day[],
  newDays: Day[],
): { from: Day; to: Day }[] {
  const same = (a: Day, b: Day) =>
    a.weekDay === b.weekDay && a.startTime === b.startTime;
  const kept = oldDays.filter((day) =>
    newDays.some((other) => same(day, other)),
  );
  const from = sortDays(oldDays.filter((day) => !kept.includes(day)));
  const to = sortDays(
    newDays.filter((day) => !kept.some((other) => same(day, other))),
  );
  return [
    ...kept.map((day) => ({ from: day, to: day })),
    ...from.map((day, index) => ({ from: day, to: to[index] })),
  ].filter((pair) => pair.to !== undefined);
}

/**
 * Troca de turma ou de dias (business-rules/turmas.md): cada aula futura vai
 * para o dia novo da mesma semana (ver pairDays). Quando o dia novo daquela
 * semana já passou (ou vem antes do início da troca) ou passa do fim da
 * recorrência, a aula não tem para onde ir. Na mesma turma, a aula do dia que
 * não mudou fica onde está. Aula fora dos dias antigos (já remanejada) também.
 */
export function planClassChange({
  appointments,
  oldDays,
  newDays,
  timeZone,
  notBefore,
  endDate,
  sameClassGroup,
}: {
  appointments: { id: string; startAt: Date }[];
  oldDays: Day[];
  newDays: Day[];
  timeZone: string;
  /** A aula nova precisa ser depois deste instante (agora ou o início da troca). */
  notBefore: Date;
  /** Fim da recorrência (data pura); sem ele, sem limite. */
  endDate: Date | null;
  /** A turma continua a mesma (só os dias mudam). */
  sameClassGroup: boolean;
}): ClassChangePlan {
  const pairs = pairDays(oldDays, newDays);
  const plan: ClassChangePlan = { moves: [], drops: [] };

  for (const appointment of appointments) {
    const local = toZonedParts(appointment.startAt, timeZone);
    const weekDay = WEEK_DAY_BY_INDEX[weekDayIndexOf(local)];
    const time = formatMinutes(local.hours * 60 + local.minutes);
    const pair = pairs.find(
      ({ from }) => from.weekDay === weekDay && from.startTime === time,
    );
    if (!pair) continue;

    // Mesmo dia da semana da aula, contado a partir da segunda dela.
    const target = pair.to;
    const shift = mondayFirst(target.weekDay) - mondayFirst(weekDay);
    const date = new Date(
      Date.UTC(local.year, local.month - 1, local.day + shift),
    );
    const day = toDateParts(date);
    const [hours, minutes] = target.startTime.split(":").map(Number);
    const startAt = zonedToUtc({ ...day, hours, minutes }, timeZone);

    // Na mesma turma, o dia que não mudou não tem o que mover.
    if (sameClassGroup && startAt.getTime() === appointment.startAt.getTime()) {
      continue;
    }

    const withinPeriod =
      !endDate || isBeforeOrSameDay(day, toDateParts(endDate));
    if (startAt > notBefore && withinPeriod) {
      plan.moves.push({ appointmentId: appointment.id, startAt });
    } else {
      plan.drops.push(appointment.id);
    }
  }

  return plan;
}
