import type { SortDir } from "./build-order-by";

// Pedaços de ordem que se repetem nas listagens de cadastro.

/** Nome sem acentos e minúsculo: "Ágata" e "agata" ficam juntas. */
export const byNormalizedName = (dir: SortDir) => ({ normalizedName: dir });

/** Status pelo deletedAt: crescente põe os ativos (sem exclusão) primeiro. */
export const activeFirst = (dir: SortDir) => ({
  deletedAt: {
    sort: dir,
    nulls: dir === "asc" ? ("first" as const) : ("last" as const),
  },
});

/** Status num campo isActive: crescente põe os ativos (true) primeiro. */
export const activeFlagFirst = (dir: SortDir) => ({
  isActive: dir === "asc" ? ("desc" as const) : ("asc" as const),
});

/** Coluna opcional: os vazios vão sempre para o fim, nos dois sentidos. */
export const nullsLast = <Field extends string>(field: Field, dir: SortDir) =>
  ({ [field]: { sort: dir, nulls: "last" as const } }) as Record<
    Field,
    { sort: SortDir; nulls: "last" }
  >;

/** Colunas das listagens só com nome e status (métodos, categorias…). */
export const NAME_STATUS_SORT_KEYS = ["name", "status"] as const;
export type NameStatusSortKey = (typeof NAME_STATUS_SORT_KEYS)[number];

/** Ordem por nome; o status desempata pelo nome A→Z. */
export const NAME_STATUS_ORDER = {
  name: (dir: SortDir) => [byNormalizedName(dir)],
  status: (dir: SortDir) => [activeFirst(dir), byNormalizedName("asc")],
};

/** Mesma ordem, para quem guarda o status em isActive (ex.: categorias de produto). */
export const NAME_ACTIVE_FLAG_ORDER = {
  name: (dir: SortDir) => [byNormalizedName(dir)],
  status: (dir: SortDir) => [activeFlagFirst(dir), byNormalizedName("asc")],
};
