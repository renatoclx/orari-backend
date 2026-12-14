import type { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import type { TermDoc } from "./term-content-rules";

/**
 * Conteúdo congelado no envio (coluna `content`, cifrada). Tudo que o termo
 * mostra e confere sai daqui, nunca do modelo nem do cadastro atual.
 */
export type FrozenTermContent = {
  body: TermDoc;
  checkItems: { key: string; label: string }[];
  /** Campos preenchidos, na ordem do envio (formato atual). */
  fields?: {
    mergeKey: string;
    label: string;
    type: "TEXT" | "DATE";
    value: string;
  }[];
  /** Formato antigo (só valores por chave); só é lido, nunca mais gravado. */
  fieldValues?: Record<string, string>;
  client: { name: string; document: string; birthDate: string };
  professional: { name: string; registration: string | null };
};

export function readFrozenContent(
  crypto: AnamnesisCryptoService,
  stored: string,
): FrozenTermContent {
  return JSON.parse(crypto.decrypt(stored)) as FrozenTermContent;
}

/**
 * Campos para exibir. Documento no formato antigo não tem rótulo: usa o da
 * chave ("TEXT:produto" vira "produto"). Sem nenhum dos dois, lista vazia.
 */
export function frozenFields(
  content: FrozenTermContent,
): { label: string; type: "TEXT" | "DATE"; value: string }[] {
  if (content.fields) {
    return content.fields.map(({ label, type, value }) => ({
      label,
      type,
      value,
    }));
  }
  return Object.entries(content.fieldValues ?? {}).map(([key, value]) => {
    const [type, ...rest] = key.split(":");
    return {
      label: rest.join(":") || key,
      type: type === "DATE" ? "DATE" : "TEXT",
      value,
    };
  });
}

/**
 * Itens marcados pelo cliente ao assinar; `null` enquanto ele não assinou.
 * Compartilhado pelo detalhe do painel e pelos apps.
 */
export function clientCheckedOf(
  signatures: { role: string; checkedItems: unknown }[],
): string[] | null {
  const clientSignature = signatures.find(
    (signature) => signature.role === "CLIENT",
  );
  return clientSignature
    ? ((clientSignature.checkedItems as string[] | null) ?? [])
    : null;
}
