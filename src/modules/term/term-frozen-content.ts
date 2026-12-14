import type { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import type { TermDoc } from "./term-content-rules";

/**
 * Conteúdo congelado no envio (coluna `content`, cifrada). Tudo que o termo
 * mostra e confere sai daqui, nunca do modelo nem do cadastro atual.
 */
export type FrozenTermContent = {
  body: TermDoc;
  checkItems: { key: string; label: string }[];
  fieldValues: Record<string, string>;
  client: { name: string; document: string; birthDate: string };
  professional: { name: string; registration: string | null };
};

export function readFrozenContent(
  crypto: AnamnesisCryptoService,
  stored: string,
): FrozenTermContent {
  return JSON.parse(crypto.decrypt(stored)) as FrozenTermContent;
}
