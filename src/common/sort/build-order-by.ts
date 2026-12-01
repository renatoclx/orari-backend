/** Sentido da ordenação pedido pela tela (clique no cabeçalho da coluna). */
export type SortDir = "asc" | "desc";
export const SORT_DIRS: readonly SortDir[] = ["asc", "desc"];

/**
 * Monta o `orderBy` do Prisma a partir da coluna pedida (ou da padrão) e do
 * sentido (padrão: crescente). O `id` vai por último como desempate, para a
 * paginação não repetir nem pular itens com o mesmo valor.
 */
export function buildOrderBy<Key extends string, OrderBy>(
  columns: Record<Key, (dir: SortDir) => OrderBy[]>,
  sortBy: Key | undefined,
  sortDir: SortDir | undefined,
  fallback: Key,
): (OrderBy | { id: SortDir })[] {
  const dir = sortDir ?? "asc";
  return [...columns[sortBy ?? fallback](dir), { id: dir }];
}
