import { describe, expect, it } from "vitest";
import { averageIntervalDays, visitsByMonth } from "./club-client.calculations";

const TZ = "America/Sao_Paulo";
const at = (value: string) => new Date(value);

describe("averageIntervalDays", () => {
  it("média entre dias diferentes, em qualquer ordem", () => {
    expect(
      averageIntervalDays(
        [
          at("2026-12-15T13:00:00Z"),
          at("2026-12-01T13:00:00Z"),
          at("2026-12-05T13:00:00Z"),
        ],
        TZ,
      ),
    ).toBe(7);
  });

  it("o mesmo dia no relógio da empresa conta uma vez", () => {
    // 22h em São Paulo já é o dia seguinte em UTC.
    const sameDay = [at("2026-12-01T13:00:00Z"), at("2026-12-02T01:00:00Z")];
    expect(averageIntervalDays(sameDay, TZ)).toBeNull();
    expect(averageIntervalDays([], TZ)).toBeNull();
  });
});

describe("visitsByMonth", () => {
  it("últimos 6 meses, com os zerados, virando o ano", () => {
    const visits = [
      at("2026-07-31T15:00:00Z"), // fora da janela
      at("2026-09-10T15:00:00Z"),
      // 23h de 31/12 em São Paulo.
      at("2027-01-01T02:00:00Z"),
      at("2027-01-05T15:00:00Z"),
    ];
    expect(visitsByMonth(visits, TZ, at("2027-01-10T12:00:00Z"))).toEqual([
      { month: "2026-08", visits: 0 },
      { month: "2026-09", visits: 1 },
      { month: "2026-10", visits: 0 },
      { month: "2026-11", visits: 0 },
      { month: "2026-12", visits: 1 },
      { month: "2027-01", visits: 1 },
    ]);
  });

  it("o mês atual é o da empresa, não o de UTC", () => {
    const months = visitsByMonth([], TZ, at("2027-01-01T02:00:00Z"));
    expect(months.at(-1)?.month).toBe("2026-12");
  });
});
