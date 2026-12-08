// Leituras básicas dos valores que chegam do cliente, usadas pela validação
// das respostas e pelas regras do mapa de aplicação.

/**
 * Data no formato AAAA-MM-DD, aceitando só datas que existem (31/02 não passa).
 * Devolve a data à meia-noite UTC, como as colunas `date` são lidas e gravadas.
 */
export function parseIsoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);

  // Datas inexistentes são "corrigidas" pelo JS (31/02 vira março); a volta ao texto denuncia.
  return Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
    ? null
    : date;
}

export const isPlainObject = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
