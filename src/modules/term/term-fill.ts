import { normalizeForSearch } from "../../common/text/normalize-for-search";
import { toZonedParts } from "../../common/time/time-zone";
import {
  formatDate,
  formatDocument,
  formatPhone,
} from "../anamnesis/anamnesis-pdf-format";
import type { TermBlock, TermDoc, TermInline } from "./term-content-rules";
import { collectPlaceholders } from "./term-content-rules";
import type { TermVariableKey } from "./term-variables";

/** Campo como o modelo o guarda na versão. */
export type TermField = {
  key: string;
  label: string;
  type: "TEXT" | "DATE";
  required: boolean;
};

/** Campo único do envio: modelos diferentes com o mesmo rótulo e tipo viram um só. */
export type MergedField = {
  mergeKey: string;
  label: string;
  type: "TEXT" | "DATE";
  required: boolean;
};

/** Tipo + rótulo sem acento e maiúsculas: a chave usada para juntar campos. */
export function mergeKeyOf(field: { label: string; type: string }): string {
  return `${field.type}:${normalizeForSearch(field.label.trim())}`;
}

/**
 * Junta os campos das versões escolhidas: mesma chave = um campo só, obrigatório
 * se algum for, com o rótulo do primeiro e na ordem da primeira aparição.
 */
export function mergeFields(
  versions: { fields: TermField[] }[],
): MergedField[] {
  const merged = new Map<string, MergedField>();
  for (const version of versions) {
    for (const field of version.fields) {
      const mergeKey = mergeKeyOf(field);
      const found = merged.get(mergeKey);
      if (found) {
        found.required = found.required || field.required;
      } else {
        merged.set(mergeKey, {
          mergeKey,
          label: field.label,
          type: field.type,
          required: field.required,
        });
      }
    }
  }
  return [...merged.values()];
}

export type TermVariableValues = Record<TermVariableKey, string | null>;

const MONTHS = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

/** Texto vazio vira null: variável sem valor impede o envio. */
const orNull = (value: string | null | undefined) => value?.trim() || null;

/** Valores das variáveis no momento do envio (CPF, telefone e datas já formatados). */
export function resolveVariables(input: {
  client: {
    name: string;
    document: string | null;
    birthDate: Date | null;
    phone: string | null;
    email: string | null;
    address: string | null;
  };
  company: {
    name: string;
    document: string | null;
    phone: string | null;
    address: string | null;
    city: string | null;
  };
  professional: { name: string; registration: string | null };
  now: Date;
  timeZone: string;
}): TermVariableValues {
  const { client, company, professional } = input;
  // "Hoje" no relógio da empresa: perto da meia-noite UTC o dia já pode ser outro.
  const today = toZonedParts(input.now, input.timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");

  return {
    "client.name": orNull(client.name),
    "client.document": client.document ? formatDocument(client.document) : null,
    "client.birthDate": client.birthDate ? formatDate(client.birthDate) : null,
    "client.phone": client.phone ? formatPhone(client.phone) : null,
    "client.email": orNull(client.email),
    "client.address": orNull(client.address),
    "company.name": orNull(company.name),
    "company.document": company.document
      ? formatDocument(company.document)
      : null,
    "company.phone": company.phone ? formatPhone(company.phone) : null,
    "company.address": orNull(company.address),
    "company.city": orNull(company.city),
    "professional.name": orNull(professional.name),
    "professional.registration": orNull(professional.registration),
    "date.today": `${pad(today.day)}/${pad(today.month)}/${today.year}`,
    "date.todayLong": `${today.day} de ${MONTHS[today.month - 1]} de ${today.year}`,
  };
}

/** Variáveis usadas no texto que estão sem valor. */
export function missingVariables(
  doc: TermDoc,
  values: TermVariableValues,
): TermVariableKey[] {
  const { variables } = collectPlaceholders(doc);
  return [...variables].filter(
    (key) => !values[key as TermVariableKey],
  ) as TermVariableKey[];
}

/** "aaaa-mm-dd" (como o campo de data envia) para dd/mm/aaaa. */
function formatFieldDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : value;
}

/**
 * Troca cada variável e campo do texto por um nó de texto simples (sem marca),
 * deixando o termo congelado. Campo opcional vazio vira "—".
 */
export function fillTermDoc(
  doc: TermDoc,
  values: TermVariableValues,
  fieldValues: Record<string, string>,
  fields: TermField[],
): TermDoc {
  const fieldByKey = new Map(fields.map((field) => [field.key, field]));

  const fillInline = (node: TermInline): TermInline => {
    if (node.type !== "placeholder") return node;
    const { source, key } = node.attrs;
    if (source === "variable") {
      return { type: "text", text: values[key as TermVariableKey] ?? "—" };
    }
    const field = fieldByKey.get(key);
    const raw = field ? (fieldValues[mergeKeyOf(field)] ?? "").trim() : "";
    if (!raw) return { type: "text", text: "—" };
    return {
      type: "text",
      text: field?.type === "DATE" ? formatFieldDate(raw) : raw,
    };
  };

  const fillBlock = (block: TermBlock): TermBlock => {
    if (block.type === "paragraph" || block.type === "heading") {
      return {
        ...block,
        content: block.content?.map(fillInline),
      } as TermBlock;
    }
    return { ...block, content: block.content.map(fillBlock) } as TermBlock;
  };

  return { type: "doc", content: doc.content.map(fillBlock) };
}
