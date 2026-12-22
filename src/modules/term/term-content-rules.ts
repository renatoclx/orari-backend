import { BadRequestException } from "@nestjs/common";
import { normalizeForSearch } from "../../common/text/normalize-for-search";
import { TERM_VARIABLE_KEYS } from "./term-variables";

/**
 * Limites do texto: tamanho do JSON e níveis de aninhamento (doc = nível 1).
 * Cada nível de lista soma 2 (lista + item): 16 dá folga para listas em três
 * níveis; o limite de tamanho do JSON já contém abuso.
 */
const MAX_JSON_LENGTH = 100_000;
const MAX_DEPTH = 16;
/** Mesma regra da chave de campo do modelo. */
const FIELD_KEY_PATTERN = /^[a-z0-9_-]{1,40}$/;
const ORDERED_LIST_TYPES = ["1", "a", "A", "i", "I"];

export type TermPlaceholder = {
  type: "placeholder";
  attrs: { source: "variable" | "field"; key: string };
};
export type TermInline =
  | { type: "text"; text: string; marks?: { type: "bold" | "italic" }[] }
  | { type: "hardBreak" }
  | TermPlaceholder;
export type TermBlock =
  | { type: "paragraph"; content?: TermInline[] }
  | { type: "heading"; attrs: { level: 2 | 3 }; content?: TermInline[] }
  | { type: "bulletList"; content: TermBlock[] }
  | {
      type: "orderedList";
      attrs?: { start?: number; type?: string | null };
      content: TermBlock[];
    }
  | { type: "listItem"; content: TermBlock[] };
export type TermDoc = { type: "doc"; content: TermBlock[] };

const INLINE_TYPES = ["text", "hardBreak", "placeholder"];
/** Filhos permitidos de cada nó que tem conteúdo. */
const ALLOWED_CHILDREN: Record<string, string[]> = {
  doc: ["paragraph", "heading", "bulletList", "orderedList"],
  paragraph: INLINE_TYPES,
  heading: INLINE_TYPES,
  bulletList: ["listItem"],
  orderedList: ["listItem"],
  listItem: ["paragraph", "bulletList", "orderedList"],
};
/** Nós que obrigatoriamente têm ao menos um filho. */
const REQUIRES_CONTENT = ["doc", "bulletList", "orderedList", "listItem"];

const invalid = () =>
  new BadRequestException("O texto do documento está em um formato inválido");

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Recusa qualquer chave fora da lista: o editor nunca manda outras. */
function onlyKeys(node: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(node).some((key) => !allowed.includes(key))) throw invalid();
}

function validateAttrs(node: Record<string, unknown>): void {
  const attrs = node.attrs;
  switch (node.type) {
    case "heading":
      if (!isObject(attrs)) throw invalid();
      onlyKeys(attrs, ["level"]);
      if (attrs.level !== 2 && attrs.level !== 3) throw invalid();
      return;
    case "orderedList":
      if (attrs === undefined) return;
      if (!isObject(attrs)) throw invalid();
      onlyKeys(attrs, ["start", "type"]);
      if (
        attrs.start !== undefined &&
        !(Number.isInteger(attrs.start) && (attrs.start as number) >= 1)
      ) {
        throw invalid();
      }
      if (
        attrs.type !== undefined &&
        attrs.type !== null &&
        !ORDERED_LIST_TYPES.includes(attrs.type as string)
      ) {
        throw invalid();
      }
      return;
    case "placeholder": {
      if (!isObject(attrs)) throw invalid();
      onlyKeys(attrs, ["source", "key"]);
      const { source, key } = attrs;
      if (typeof key !== "string") throw invalid();
      if (source === "variable") {
        if (!(TERM_VARIABLE_KEYS as readonly string[]).includes(key)) {
          throw new BadRequestException(
            `O texto usa um dado que não existe: ${key}`,
          );
        }
      } else if (source === "field") {
        if (!FIELD_KEY_PATTERN.test(key)) throw invalid();
      } else {
        throw invalid();
      }
      return;
    }
    default:
      // O editor pode emitir `attrs: {}`; qualquer chave é recusada.
      if (attrs === undefined) return;
      if (!isObject(attrs) || Object.keys(attrs).length > 0) throw invalid();
  }
}

function validateNode(node: unknown, depth: number): void {
  if (depth > MAX_DEPTH || !isObject(node)) throw invalid();
  const type = node.type;
  if (typeof type !== "string") throw invalid();

  if (type === "text") {
    onlyKeys(node, ["type", "text", "marks"]);
    if (typeof node.text !== "string" || node.text.length === 0)
      throw invalid();
    if (node.marks !== undefined) {
      if (!Array.isArray(node.marks)) throw invalid();
      for (const mark of node.marks) {
        if (!isObject(mark)) throw invalid();
        onlyKeys(mark, ["type"]);
        if (mark.type !== "bold" && mark.type !== "italic") throw invalid();
      }
    }
    return;
  }

  const known =
    type === "hardBreak" || type === "placeholder" || type in ALLOWED_CHILDREN;
  if (!known) throw invalid();
  onlyKeys(node, ["type", "attrs", "content"]);
  validateAttrs(node);

  const allowedChildren = ALLOWED_CHILDREN[type];
  if (!allowedChildren) {
    // hardBreak e placeholder não têm filhos.
    if (node.content !== undefined) throw invalid();
    return;
  }
  const content = node.content;
  if (content === undefined) {
    if (REQUIRES_CONTENT.includes(type)) throw invalid();
    return;
  }
  if (!Array.isArray(content)) throw invalid();
  if (content.length === 0 && REQUIRES_CONTENT.includes(type)) throw invalid();
  for (const child of content) {
    if (!isObject(child) || !allowedChildren.includes(child.type as string)) {
      throw invalid();
    }
    validateNode(child, depth + 1);
  }
}

/** Há texto com algo além de espaços, ou ao menos um placeholder? */
function hasVisibleContent(node: unknown): boolean {
  if (!isObject(node)) return false;
  if (node.type === "placeholder") return true;
  if (node.type === "text") {
    return typeof node.text === "string" && node.text.trim().length > 0;
  }
  return Array.isArray(node.content) && node.content.some(hasVisibleContent);
}

/**
 * Confere o JSON do editor: só os nós e marcas permitidos, tamanho e
 * profundidade limitados, não vazio e com variáveis conhecidas. Devolve o
 * mesmo objeto, agora tipado.
 */
export function validateTermBody(body: unknown): TermDoc {
  if (!isObject(body) || body.type !== "doc") throw invalid();
  let size: number;
  try {
    size = JSON.stringify(body).length;
  } catch {
    throw invalid();
  }
  if (size > MAX_JSON_LENGTH) {
    throw new BadRequestException("O texto do documento é grande demais");
  }
  validateNode(body, 1);
  if (!hasVisibleContent(body)) {
    throw new BadRequestException("O texto do documento está vazio");
  }
  return body as unknown as TermDoc;
}

/** Separa as variáveis e os campos usados no texto (já validado). */
export function collectPlaceholders(doc: TermDoc): {
  variables: Set<string>;
  fields: Set<string>;
} {
  const variables = new Set<string>();
  const fields = new Set<string>();
  const walk = (node: { type: string; content?: unknown[] }) => {
    if (node.type === "placeholder") {
      const { source, key } = (node as TermPlaceholder).attrs;
      (source === "variable" ? variables : fields).add(key);
      return;
    }
    (
      node.content as { type: string; content?: unknown[] }[] | undefined
    )?.forEach(walk);
  };
  walk(doc);
  return { variables, fields };
}

/**
 * Confere os campos do modelo contra o texto: chave e rótulo sem repetição
 * (rótulo ignora acento e maiúsculas), todo campo do texto existe e todo campo
 * declarado aparece no texto.
 */
export function validateTermFields(
  fields: { key: string; label: string }[],
  usedFieldKeys: Set<string>,
): void {
  const keys = new Set<string>();
  const labels = new Set<string>();
  for (const field of fields) {
    if (keys.has(field.key)) throw invalid();
    keys.add(field.key);
    const label = normalizeForSearch(field.label);
    if (labels.has(label)) {
      throw new BadRequestException(
        `Já existe um campo chamado "${field.label}"`,
      );
    }
    labels.add(label);
  }
  for (const key of usedFieldKeys) {
    if (!keys.has(key)) {
      throw new BadRequestException(
        `O texto usa um campo que não existe: ${key}`,
      );
    }
  }
  for (const field of fields) {
    if (!usedFieldKeys.has(field.key)) {
      throw new BadRequestException(
        `O campo "${field.label}" não aparece no texto`,
      );
    }
  }
}
