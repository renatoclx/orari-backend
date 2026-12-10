/**
 * Dados que o texto do termo pode usar como variável (lista fixa). O texto só
 * guarda a chave; o valor é preenchido na hora de gerar o termo do cliente.
 */
export const TERM_VARIABLE_KEYS = [
  "client.name",
  "client.document",
  "client.birthDate",
  "client.phone",
  "client.email",
  "client.address",
  "company.name",
  "company.document",
  "company.phone",
  "company.address",
  "company.city",
  "professional.name",
  "professional.registration",
  "date.today",
  "date.todayLong",
] as const;

export type TermVariableKey = (typeof TERM_VARIABLE_KEYS)[number];
