import { describe, expect, it } from "vitest";
import { assertValidAccess } from "./access-rules";
import { FEATURE_CATALOG } from "./access-catalog";
import { planFeatureAccessRows } from "./plan-templates";

const asInput = (plan: "ESSENTIAL" | "PLUS" | "CLINICAL") =>
  planFeatureAccessRows(plan).map((row) => ({
    feature: row.feature,
    view: row.canView,
    edit: row.canEdit,
    create: row.canCreate,
    remove: row.canRemove,
  }));

describe("planFeatureAccessRows", () => {
  it("os três planos passam nas regras da matriz", () => {
    for (const plan of ["ESSENTIAL", "PLUS", "CLINICAL"] as const) {
      expect(() => assertValidAccess(asInput(plan))).not.toThrow();
    }
  });

  it("Essential: contas a receber só para ver; com pacotes, sem fichas e turmas", () => {
    const rows = planFeatureAccessRows("ESSENTIAL");
    expect(rows.find((row) => row.feature === "payments")).toEqual({
      feature: "payments",
      canView: true,
      canEdit: false,
      canCreate: false,
      canRemove: false,
    });
    const keys = rows.map((row) => row.feature);
    for (const key of ["payables", "cash-flow", "anamnesis", "class-groups"]) {
      expect(keys).not.toContain(key);
    }
    for (const key of ["tabs", "plans", "contracts"]) {
      expect(keys).toContain(key);
    }
  });

  it("Plus: tudo menos anamnese e turmas; Clinical: tudo", () => {
    const plus = planFeatureAccessRows("PLUS").map((row) => row.feature);
    expect(plus).toContain("payables");
    expect(plus).toContain("cash-flow");
    expect(plus).not.toContain("anamnesis");
    expect(plus).not.toContain("class-groups");
    expect(planFeatureAccessRows("CLINICAL")).toHaveLength(
      FEATURE_CATALOG.length,
    );
  });

  it("Clube: nos três modelos, com as quatro ações", () => {
    for (const plan of ["ESSENTIAL", "PLUS", "CLINICAL"] as const) {
      expect(
        planFeatureAccessRows(plan).find((row) => row.feature === "club"),
      ).toEqual({
        feature: "club",
        canView: true,
        canEdit: true,
        canCreate: true,
        canRemove: true,
      });
    }
  });

  it("modelos de termo: só no Clinical (com as quatro ações)", () => {
    const clinical = planFeatureAccessRows("CLINICAL").find(
      (row) => row.feature === "term-templates",
    );
    expect(clinical).toEqual({
      feature: "term-templates",
      canView: true,
      canEdit: true,
      canCreate: true,
      canRemove: true,
    });
    for (const plan of ["PLUS", "ESSENTIAL"] as const) {
      const keys = planFeatureAccessRows(plan).map((row) => row.feature);
      expect(keys).not.toContain("term-templates");
    }
  });

  it("termos enviados: só no Clinical (com as quatro ações)", () => {
    const clinical = planFeatureAccessRows("CLINICAL").find(
      (row) => row.feature === "terms",
    );
    expect(clinical).toEqual({
      feature: "terms",
      canView: true,
      canEdit: true,
      canCreate: true,
      canRemove: true,
    });
    for (const plan of ["PLUS", "ESSENTIAL"] as const) {
      const keys = planFeatureAccessRows(plan).map((row) => row.feature);
      expect(keys).not.toContain("terms");
    }
  });
});
