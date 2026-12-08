import { describe, expect, it } from "vitest";
import { parseIsoDate } from "./anamnesis-parse";

describe("parseIsoDate", () => {
  it("aceita datas que existem, inclusive 29/02 de ano bissexto", () => {
    expect(parseIsoDate("2026-10-27")?.toISOString()).toBe(
      "2026-10-27T00:00:00.000Z",
    );
    expect(parseIsoDate("2028-02-29")).not.toBeNull();
  });

  it.each([
    "2026-02-30",
    "2027-02-29",
    "2026-13-01",
    "27/10/2026",
    "2026-1-1",
    "",
  ])("recusa %j", (value) => {
    expect(parseIsoDate(value)).toBeNull();
  });
});
