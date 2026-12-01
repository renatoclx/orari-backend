import { describe, expect, it } from "vitest";
import { buildOrderBy, type SortDir } from "./build-order-by";
import { NAME_ACTIVE_FLAG_ORDER, NAME_STATUS_ORDER } from "./common-orders";

const columns: Record<"name" | "birthDate", (dir: SortDir) => object[]> = {
  name: (dir) => [{ name: dir }],
  birthDate: (dir) => [{ birthDate: { sort: dir, nulls: "last" } }],
};

describe("buildOrderBy", () => {
  it("usa a coluna padrão, crescente, com o id de desempate", () => {
    expect(buildOrderBy(columns, undefined, undefined, "name")).toEqual([
      { name: "asc" },
      { id: "asc" },
    ]);
  });

  it("usa a coluna e o sentido pedidos", () => {
    expect(buildOrderBy(columns, "birthDate", "desc", "name")).toEqual([
      { birthDate: { sort: "desc", nulls: "last" } },
      { id: "desc" },
    ]);
  });

  it("status: ativos primeiro (deletedAt ou isActive), desempate pelo nome", () => {
    expect(buildOrderBy(NAME_STATUS_ORDER, "status", "asc", "name")).toEqual([
      { deletedAt: { sort: "asc", nulls: "first" } },
      { normalizedName: "asc" },
      { id: "asc" },
    ]);
    expect(
      buildOrderBy(NAME_ACTIVE_FLAG_ORDER, "status", "desc", "name"),
    ).toEqual([{ isActive: "asc" }, { normalizedName: "asc" }, { id: "desc" }]);
  });
});
