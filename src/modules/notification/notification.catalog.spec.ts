import { describe, expect, it } from "vitest";
import { categoriesFor } from "./notification.catalog";

describe("categoriesFor", () => {
  it("o aviso de termo chega a quem administra e a quem atende", () => {
    expect(categoriesFor("ADMIN")).toContain("TERM");
    expect(categoriesFor("PROFESSIONAL")).toContain("TERM");
  });
});
