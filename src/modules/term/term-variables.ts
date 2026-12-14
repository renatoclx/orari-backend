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

/** Rótulos das variáveis nas mensagens de erro (os mesmos do editor de modelos). */
export const TERM_VARIABLE_LABELS: Record<TermVariableKey, string> = {
  "client.name": "Nome do cliente",
  "client.document": "CPF do cliente",
  "client.birthDate": "Data de nascimento",
  "client.phone": "Telefone do cliente",
  "client.email": "E-mail do cliente",
  "client.address": "Endereço do cliente",
  "company.name": "Nome da empresa",
  "company.document": "CPF/CNPJ da empresa",
  "company.phone": "Telefone da empresa",
  "company.address": "Endereço da empresa",
  "company.city": "Cidade/UF da empresa",
  "professional.name": "Nome do profissional",
  "professional.registration": "Registro profissional",
  "date.today": "Data de hoje",
  "date.todayLong": "Data de hoje por extenso",
};
