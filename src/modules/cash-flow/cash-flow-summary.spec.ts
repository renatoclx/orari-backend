import { describe, expect, it } from "vitest";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import { summarizeCashFlow, type SummaryInput } from "./cash-flow-summary";

const d = (value: number) => new Decimal(value);

// Dezembro de 2026 por dia, hoje 03/12, sem saldo e sem lançamentos.
function input(overrides: Partial<SummaryInput> = {}): SummaryInput {
  return {
    view: "day",
    periods: Array.from(
      { length: 31 },
      (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`,
    ),
    today: "2026-12-03",
    opening: null,
    received: [],
    receivable: [],
    paid: [],
    payable: [],
    ...overrides,
  };
}

const day = (result: ReturnType<typeof summarizeCashFlow>, date: string) =>
  result.periods.find((period) => period.period === date)!;

describe("summarizeCashFlow", () => {
  it("soma entradas por origem e saídas por categoria no dia certo", () => {
    const result = summarizeCashFlow(
      input({
        received: [
          { date: "2026-12-02", amount: d(100), origin: "appointments" },
          { date: "2026-12-02", amount: d(50), origin: "packages" },
        ],
        paid: [{ date: "2026-12-02", amount: d(30), categoryId: "cat-a" }],
      }),
    );
    const period = day(result, "2026-12-02");
    expect(period.inflow).toBe("150.00");
    expect(period.outflow).toBe("30.00");
    expect(period.net).toBe("120.00");
    expect(period.inflows.appointments.realized).toBe("100.00");
    expect(period.inflows.packages.realized).toBe("50.00");
    expect(period.outflows["cat-a"].realized).toBe("30.00");
    expect(day(result, "2026-12-01").inflow).toBe("0.00");
  });

  it("previsto conta no período e no saldo, separado do realizado", () => {
    const result = summarizeCashFlow(
      input({
        receivable: [
          { date: "2026-12-05", amount: d(200), origin: "packages" },
        ],
        payable: [{ date: "2026-12-05", amount: d(80), categoryId: "cat-b" }],
      }),
    );
    const period = day(result, "2026-12-05");
    expect(period.forecast).toBe(true);
    expect(period.inflows.packages.forecast).toBe("200.00");
    expect(period.inflows.packages.realized).toBe("0.00");
    expect(period.outflows["cat-b"].forecast).toBe("80.00");
    expect(period.inflow).toBe("200.00");
    expect(period.net).toBe("120.00");
    expect(day(result, "2026-12-03").forecast).toBe(false);
  });

  it("saldo corre a partir do saldo carregado", () => {
    const result = summarizeCashFlow(
      input({
        opening: {
          amount: d(700),
          startDate: "2026-11-01",
          carried: d(1000),
        },
        received: [
          { date: "2026-12-01", amount: d(100), origin: "appointments" },
        ],
        paid: [{ date: "2026-12-02", amount: d(40), categoryId: "cat-a" }],
      }),
    );
    expect(day(result, "2026-12-01").openingBalance).toBe("1000.00");
    expect(day(result, "2026-12-01").closingBalance).toBe("1100.00");
    expect(day(result, "2026-12-02").openingBalance).toBe("1100.00");
    expect(day(result, "2026-12-02").closingBalance).toBe("1060.00");
    expect(result.totals.openingBalance).toBe("1000.00");
    expect(result.totals.closingBalance).toBe("1060.00");
  });

  it("data de início no meio do intervalo", () => {
    const result = summarizeCashFlow(
      input({
        opening: { amount: d(500), startDate: "2026-12-15", carried: d(9) },
        received: [
          { date: "2026-12-14", amount: d(70), origin: "appointments" },
          { date: "2026-12-15", amount: d(10), origin: "appointments" },
        ],
      }),
    );
    const before = day(result, "2026-12-14");
    expect(before.inflow).toBe("70.00");
    expect(before.openingBalance).toBeNull();
    expect(before.closingBalance).toBeNull();
    const start = day(result, "2026-12-15");
    expect(start.openingBalance).toBe("500.00");
    expect(start.closingBalance).toBe("510.00");
    expect(result.totals.openingBalance).toBeNull();
    expect(result.totals.closingBalance).toBe("510.00");
  });

  it("sem saldo inicial, sem saldo", () => {
    const result = summarizeCashFlow(
      input({
        received: [
          { date: "2026-12-01", amount: d(100), origin: "appointments" },
        ],
      }),
    );
    for (const period of result.periods) {
      expect(period.openingBalance).toBeNull();
      expect(period.closingBalance).toBeNull();
    }
    expect(result.totals.inflow).toBe("100.00");
  });

  it("visão mensal soma os dias do mês", () => {
    const result = summarizeCashFlow(
      input({
        view: "month",
        periods: ["2026-11", "2026-12"],
        opening: { amount: d(0), startDate: "2026-10-01", carried: d(1000) },
        received: [
          { date: "2026-11-30", amount: d(30), origin: "products" },
          { date: "2026-12-01", amount: d(20), origin: "products" },
        ],
      }),
    );
    const [november, december] = result.periods;
    expect(november.inflows.products.realized).toBe("30.00");
    expect(december.inflows.products.realized).toBe("20.00");
    expect(november.closingBalance).toBe("1030.00");
    expect(december.openingBalance).toBe("1030.00");
    expect(december.closingBalance).toBe("1050.00");
    expect(december.forecast).toBe(false);
  });

  it("mês com a data de início no meio: só o saldo final", () => {
    const result = summarizeCashFlow(
      input({
        view: "month",
        periods: ["2026-11", "2026-12"],
        opening: { amount: d(500), startDate: "2026-12-10", carried: d(9) },
        received: [
          { date: "2026-12-05", amount: d(70), origin: "appointments" },
          { date: "2026-12-12", amount: d(10), origin: "appointments" },
        ],
      }),
    );
    const [november, december] = result.periods;
    expect(november.closingBalance).toBeNull();
    expect(december.openingBalance).toBeNull();
    expect(december.closingBalance).toBe("510.00");
  });

  it("saldo inicial negativo", () => {
    const result = summarizeCashFlow(
      input({
        opening: { amount: d(0), startDate: "2026-11-01", carried: d(-200) },
        received: [
          { date: "2026-12-01", amount: d(50), origin: "appointments" },
        ],
      }),
    );
    expect(day(result, "2026-12-01").closingBalance).toBe("-150.00");
  });
});
