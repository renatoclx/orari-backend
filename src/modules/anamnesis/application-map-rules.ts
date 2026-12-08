import { BadRequestException } from "@nestjs/common";
import { isPlainObject, parseIsoDate } from "./anamnesis-parse";

// Mapa de aplicação: limites e paleta (a mesma do ColorField do frontend; a cor
// do ponto é dado do cliente, por isso a lista fica no código).
export const MAX_APPLICATION_POINTS = 100;
const MAX_REGION_LENGTH = 100;
const MAX_DOSE = 9999;
export const APPLICATION_MAP_COLORS: readonly string[] = [
  "#EF4444",
  "#F97316",
  "#F59E0B",
  "#22C55E",
  "#14B8A6",
  "#22D3EE",
  "#2563EB",
  "#8B5CF6",
  "#EC4899",
  "#71717A",
];
const DOSE_UNITS = ["U", "ml"] as const;
const APPLICATION_VIAS = ["ID", "SC", "IM"] as const;
const POINT_KEYS = [
  "x",
  "y",
  "region",
  "dose",
  "unit",
  "via",
  "color",
  "date",
  "history",
];
const APPLICATION_KEYS = ["date", "dose", "unit", "via"];
// Limite de aplicações anteriores guardadas num ponto (folga para anos de retoques).
const MAX_POINT_HISTORY = 50;

/** Uma aplicação já feita num ponto: o que fica no histórico dele. */
export interface PointApplication {
  date: string;
  dose: number;
  unit: (typeof DOSE_UNITS)[number];
  via: (typeof APPLICATION_VIAS)[number];
}

/** Ponto do mapa: posição em % da imagem (0 a 100) e o que foi aplicado nele. */
export interface ApplicationPoint {
  x: number;
  y: number;
  region: string;
  dose: number;
  unit: (typeof DOSE_UNITS)[number];
  via: (typeof APPLICATION_VIAS)[number];
  color: string;
  /** Dia da aplicação atual do ponto (AAAA-MM-DD). */
  date: string;
  /**
   * Aplicações anteriores no mesmo lugar, da mais antiga para a mais recente.
   * Só existe quando o ponto recebeu uma nova aplicação em outra consulta.
   */
  history?: PointApplication[];
}

export interface ApplicationMapAnswer {
  points: ApplicationPoint[];
}

const round2 = (value: number) => Math.round(value * 100) / 100;

// Até duas casas decimais, com folga para o ponto flutuante (1.1 * 100 = 110.00000000000001).
const hasAtMostTwoDecimals = (value: number) =>
  Math.abs(value * 100 - Math.round(value * 100)) < 1e-9;

const isPosition = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 100;

/**
 * Mapa de aplicação: { points: [...] }, de 1 a 100 pontos. A posição é guardada
 * com 2 casas (precisão de sobra para a imagem) e a cor em maiúsculas. O erro
 * cita o ponto pelo número, na ordem em que foram marcados.
 */
export function validateApplicationMap(
  value: unknown,
  fail: (reason: string) => never,
): ApplicationMapAnswer {
  if (
    !isPlainObject(value) ||
    !Array.isArray(value.points) ||
    Object.keys(value).some((key) => key !== "points")
  ) {
    return fail('informe { "points": [...] }');
  }
  if (value.points.length === 0) {
    return fail("informe ao menos um ponto");
  }
  if (value.points.length > MAX_APPLICATION_POINTS) {
    return fail(`informe até ${MAX_APPLICATION_POINTS} pontos`);
  }

  const points = value.points.map((raw: unknown, index): ApplicationPoint => {
    const pointFail = (reason: string): never =>
      fail(`ponto ${index + 1}: ${reason}`);

    if (!isPlainObject(raw)) {
      return pointFail("informe os dados do ponto");
    }
    if (Object.keys(raw).some((key) => !POINT_KEYS.includes(key))) {
      return pointFail("campo não aceito");
    }
    if (!isPosition(raw.x) || !isPosition(raw.y)) {
      return pointFail("posição inválida");
    }
    const region = typeof raw.region === "string" ? raw.region.trim() : "";
    if (!region) {
      return pointFail("informe a região");
    }
    if (region.length > MAX_REGION_LENGTH) {
      return pointFail(`a região aceita até ${MAX_REGION_LENGTH} caracteres`);
    }
    if (!isValidDose(raw.dose)) {
      return pointFail(
        "informe a dose (maior que zero, até 9.999, com até 2 casas)",
      );
    }
    const unit = DOSE_UNITS.find((item) => item === raw.unit);
    if (!unit) {
      return pointFail("unidade deve ser U ou ml");
    }
    const via = APPLICATION_VIAS.find((item) => item === raw.via);
    if (!via) {
      return pointFail("via deve ser ID, SC ou IM");
    }
    const color = typeof raw.color === "string" ? raw.color.toUpperCase() : "";
    if (!APPLICATION_MAP_COLORS.includes(color)) {
      return pointFail("cor fora da paleta");
    }
    if (typeof raw.date !== "string" || !parseIsoDate(raw.date)) {
      return pointFail("data inválida");
    }
    const history = validatePointHistory(raw.history);
    if (history === null) {
      return pointFail("histórico inválido");
    }
    // Do mais antigo ao atual: cada data igual ou posterior à anterior.
    const dates = [...history.map((item) => item.date), raw.date];
    if (dates.some((date, i) => i > 0 && date < dates[i - 1])) {
      return pointFail("o histórico deve seguir a ordem das datas");
    }

    return {
      x: round2(raw.x),
      y: round2(raw.y),
      region,
      dose: raw.dose,
      unit,
      via,
      color,
      date: raw.date,
      // Histórico vazio não é guardado: o ponto fica como os antigos.
      ...(history.length > 0 && { history }),
    };
  });

  return { points };
}

const isValidDose = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  value > 0 &&
  value <= MAX_DOSE &&
  hasAtMostTwoDecimals(value);

/**
 * Histórico de um ponto: lista de { date, dose, unit, via }, até 50 itens.
 * Ausente vale como vazio; formato errado devolve null.
 */
function validatePointHistory(value: unknown): PointApplication[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_POINT_HISTORY) return null;
  const items: PointApplication[] = [];
  for (const raw of value) {
    if (
      !isPlainObject(raw) ||
      Object.keys(raw).some((key) => !APPLICATION_KEYS.includes(key))
    ) {
      return null;
    }
    const unit = DOSE_UNITS.find((item) => item === raw.unit);
    const via = APPLICATION_VIAS.find((item) => item === raw.via);
    if (
      typeof raw.date !== "string" ||
      !parseIsoDate(raw.date) ||
      !isValidDose(raw.dose) ||
      !unit ||
      !via
    ) {
      return null;
    }
    items.push({ date: raw.date, dose: raw.dose, unit, via });
  }
  return items;
}

const sameApplication = (a: PointApplication, b: PointApplication) =>
  APPLICATION_KEYS.every(
    (key) =>
      a[key as keyof PointApplication] === b[key as keyof PointApplication],
  );

const sameHistory = (a: PointApplication[] = [], b: PointApplication[] = []) =>
  a.length === b.length && a.every((item, i) => sameApplication(item, b[i]));

const samePoint = (a: ApplicationPoint, b: ApplicationPoint) =>
  POINT_KEYS.every(
    (key) =>
      key === "history" ||
      a[key as keyof ApplicationPoint] === b[key as keyof ApplicationPoint],
  ) && sameHistory(a.history, b.history);

// A aplicação atual de um ponto, como entra no histórico.
const currentApplication = (point: ApplicationPoint): PointApplication => ({
  date: point.date,
  dose: point.dose,
  unit: point.unit,
  via: point.via,
});

/**
 * O mapa é um só por ficha e o que foi aplicado numa consulta não se perde.
 * No acompanhamento, os pontos do último registro do mapa vêm na mesma ordem e
 * no mesmo lugar; cada um fica igual ou recebe uma nova aplicação, que leva os
 * valores antigos para o fim do histórico do ponto. A data de cada aplicação é a
 * informada pelo profissional e não pode passar da data da consulta.
 * `consultationDate` e as datas dos pontos são AAAA-MM-DD.
 */
export function checkApplicationMapHistory(
  label: string,
  next: ApplicationMapAnswer,
  consultationDate: string,
  previous?: { points: ApplicationPoint[]; consultationDate: string },
): void {
  const fail = (reason: string): never => {
    throw new BadRequestException(`Resposta da pergunta "${label}": ${reason}`);
  };
  const notAfterConsultation = (point: ApplicationPoint, index: number) => {
    if (point.date > consultationDate) {
      fail(`ponto ${index + 1}: a data não pode ser depois da consulta`);
    }
  };

  if (!previous) {
    next.points.forEach(notAfterConsultation);
    return;
  }

  // Os registros são ordenados pela data da consulta: um acompanhamento
  // retroativo que mexe no mapa ficaria antes do último e seria encoberto.
  if (consultationDate < previous.consultationDate) {
    fail(
      "a data da consulta não pode ser anterior à do último registro do mapa",
    );
  }
  const kept =
    next.points.length >= previous.points.length &&
    previous.points.every(
      (point, index) =>
        point.x === next.points[index].x && point.y === next.points[index].y,
    );
  if (!kept) {
    fail(
      "os pontos de consultas anteriores não podem ser removidos nem mudar de lugar",
    );
  }

  previous.points.forEach((before, index) => {
    const point = next.points[index];
    if (samePoint(before, point)) return;
    // Nova aplicação: o histórico de antes, mais a aplicação que era a atual.
    const expected = [...(before.history ?? []), currentApplication(before)];
    if (!sameHistory(point.history, expected)) {
      fail(
        `ponto ${index + 1}: o histórico de aplicações não pode ser alterado`,
      );
    }
    if (point.date < before.date) {
      fail(
        `ponto ${index + 1}: a nova aplicação não pode ser anterior à última`,
      );
    }
    notAfterConsultation(point, index);
  });

  // A data de cada ponto novo é a que o profissional informou, até a da consulta.
  next.points
    .slice(previous.points.length)
    .forEach((point, offset) =>
      notAfterConsultation(point, previous.points.length + offset),
    );
}
