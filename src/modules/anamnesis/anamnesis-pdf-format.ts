import { AnamnesisQuestionType } from "../../../generated/prisma/enums";
import { toZonedParts } from "../../common/time/time-zone";
import { AnswerValue, YesNoAnswer } from "./anamnesis-answer-rules";
import {
  ApplicationMapAnswer,
  ApplicationPoint,
} from "./application-map-rules";

// Textos prontos para o PDF (funções puras: a montagem do documento só os junta).

const pad = (value: number) => String(value).padStart(2, "0");

/** Data de coluna `date` (meia-noite UTC) como dd/mm/aaaa. */
export function formatDate(date: Date): string {
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}

/** Instante como dd/mm/aaaa HH:mm no relógio da empresa. */
export function formatDateTime(date: Date, timeZone: string): string {
  const { year, month, day, hours, minutes } = toZonedParts(date, timeZone);

  return `${pad(day)}/${pad(month)}/${year} ${pad(hours)}:${pad(minutes)}`;
}

/** Idade em anos completos na data de hoje (no relógio da empresa); null sem nascimento. */
export function ageInYears(
  birthDate: Date | null,
  now: Date,
  timeZone: string,
): number | null {
  if (!birthDate) {
    return null;
  }
  const today = toZonedParts(now, timeZone);
  const birthMonth = birthDate.getUTCMonth() + 1;
  const birthDay = birthDate.getUTCDate();
  const hadBirthday =
    today.month > birthMonth ||
    (today.month === birthMonth && today.day >= birthDay);

  return today.year - birthDate.getUTCFullYear() - (hadBirthday ? 0 : 1);
}

/** CPF (11) ou CNPJ (14, numérico ou alfanumérico) com máscara; outro tamanho segue como está. */
export function formatDocument(document: string): string {
  if (document.length === 11) {
    return document.replace(/^(.{3})(.{3})(.{3})(.{2})$/, "$1.$2.$3-$4");
  }
  if (document.length === 14) {
    return document.replace(
      /^(.{2})(.{3})(.{3})(.{4})(.{2})$/,
      "$1.$2.$3/$4-$5",
    );
  }
  return document;
}

/** Telefone de 10 ou 11 dígitos (DDD + número) com máscara. */
export function formatPhone(phone: string): string {
  return phone.replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");
}

interface AddressParts {
  cep: string;
  street: string;
  number: string;
  complement: string | null;
  neighborhood: string | null;
  city: { name: string; state: { acronym: string } };
}

/** "Rua A, 10, apto 2 - Centro - Cidade/UF - CEP 12345-678". */
export function formatAddress(address: AddressParts): string {
  const street = [address.street, address.number, address.complement]
    .filter(Boolean)
    .join(", ");

  return [
    street,
    address.neighborhood,
    `${address.city.name}/${address.city.state.acronym}`,
    `CEP ${address.cep.replace(/^(\d{5})(\d{3})$/, "$1-$2")}`,
  ]
    .filter(Boolean)
    .join(" - ");
}

const number = (value: number) =>
  value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

/** Dose de um ponto do mapa com a unidade: "6 U", "1,5 ml". */
export function formatDose(point: Pick<ApplicationPoint, "dose" | "unit">) {
  return `${number(point.dose)} ${point.unit}`;
}

/**
 * Total do mapa por unidade, U antes de ml: "10 U · 1,5 ml". Unidades
 * diferentes nunca se somam (toxina em U, preenchedor em ml).
 */
export function applicationMapTotal(points: ApplicationPoint[]): string {
  return (["U", "ml"] as const)
    .map((unit) => {
      const ofUnit = points.filter((point) => point.unit === unit);
      if (ofUnit.length === 0) return null;
      // Soma em centésimos: as doses têm até 2 casas e assim não acumulam erro.
      const total =
        ofUnit.reduce((sum, point) => sum + Math.round(point.dose * 100), 0) /
        100;
      return formatDose({ dose: total, unit });
    })
    .filter(Boolean)
    .join(" · ");
}

interface QuestionForPdf {
  type: AnamnesisQuestionType;
  detailLabel: string | null;
}

/**
 * Pergunta auxiliar do sim ou não ("Qual?") e o que foi escrito nela, para o
 * papel mostrar abaixo da resposta principal; nulo sem detalhe.
 */
export function yesNoDetail(
  question: QuestionForPdf,
  value: AnswerValue | undefined,
): { label: string; text: string } | null {
  if (question.type !== AnamnesisQuestionType.YES_NO || value === undefined) {
    return null;
  }
  const { answer, detail } = value as YesNoAnswer;
  return answer && detail
    ? { label: question.detailLabel ?? "Detalhe", text: detail }
    : null;
}

/**
 * Resposta como aparece no papel; sem resposta, um traço. No sim ou não, só
 * "Sim" ou "Não": o detalhe vem à parte (`yesNoDetail`).
 */
export function formatAnswer(
  question: QuestionForPdf,
  value: AnswerValue | undefined,
): string {
  if (value === undefined) {
    return "—";
  }

  switch (question.type) {
    case AnamnesisQuestionType.YES_NO: {
      return (value as YesNoAnswer).answer ? "Sim" : "Não";
    }
    case AnamnesisQuestionType.MULTIPLE_CHOICE:
      return (value as string[]).join(", ");
    case AnamnesisQuestionType.DATE: {
      const [year, month, day] = (value as string).split("-");
      return `${day}/${month}/${year}`;
    }
    case AnamnesisQuestionType.NUMBER:
      return (value as number).toLocaleString("pt-BR");
    case AnamnesisQuestionType.SCALE:
      return `${value as number} de 10`;
    case AnamnesisQuestionType.APPLICATION_MAP: {
      const { points } = value as ApplicationMapAnswer;
      const count = `${points.length} ${points.length === 1 ? "ponto" : "pontos"}`;
      return `${count} · ${applicationMapTotal(points)}`;
    }
    default:
      return value as string;
  }
}
