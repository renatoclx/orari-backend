import { describe, expect, it } from "vitest";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import type { ClubState } from "./club-state";
import { balanceOf, coverageOf } from "./club-coverage";
import { statusOf } from "./club-status";

const date = (value: string) => new Date(`${value}T00:00:00Z`);

const benefit = (id: string, extra: object = {}) => ({
  id,
  termId: "t1",
  allServices: false,
  quantity: 4,
  period: "MONTH",
  position: 0,
  services: [{ service: { id: "corte", name: "Corte" } }],
  ...extra,
});
const payment = (extra: object = {}) => ({
  id: "p1",
  amount: new Decimal(150),
  status: "PAID",
  dueDate: date("2026-12-20"),
  paidAt: date("2026-12-20"),
  updatedAt: null,
  ...extra,
});
const term = (extra: object = {}) => ({
  id: "t1",
  clubId: "flex",
  club: { id: "flex", name: "Flex" },
  validFrom: date("2026-12-20"),
  billing: "MONTHLY",
  payment: null,
  weekDays: ["MONDAY", "TUESDAY", "WEDNESDAY"],
  commissionPercent: new Decimal(80),
  benefits: [benefit("b1")],
  ...extra,
});
// Mensal desde 20/12/2026 (domingo), com o primeiro mês pago.
const state = (extra: object = {}) =>
  ({
    startDate: date("2026-12-20"),
    anchorDate: date("2026-12-20"),
    endDate: null,
    endedAt: null,
    cancelledAt: null,
    company: { timezone: "America/Sao_Paulo", clubSettings: null },
    terms: [term()],
    cycles: [
      {
        id: "c1",
        termId: "t1",
        startDate: date("2026-12-20"),
        endDate: date("2027-01-19"),
        payment: payment(),
      },
    ],
    usages: [],
    ...extra,
  }) as unknown as ClubState;
const used = (
  count: number,
  periodStart = "2026-12-20",
  status = "SCHEDULED",
) =>
  Array.from({ length: count }, () => ({
    benefitId: "b1",
    periodStart: date(periodStart),
    appointment: { status },
  }));
const ask = (
  current: ClubState,
  day = "2026-12-22",
  serviceId = "corte",
  today = "2026-12-22",
) => coverageOf(current, { serviceId, date: date(day), today: date(today) });
const reason = (result: ReturnType<typeof ask>) =>
  result.covered ? null : result.reason;

describe("coverageOf", () => {
  it("cobre no dia, no serviço e com saldo, levando a comissão do clube", () => {
    const result = ask(state());
    expect(result.covered && result.periodStart).toEqual(date("2026-12-20"));
    expect(result.covered && result.commissionPercent.toFixed(0)).toBe("80");
  });

  it("explica o que ficou de fora", () => {
    expect(reason(ask(state(), "2026-12-24"))).toBe("DAY");
    expect(reason(ask(state(), "2026-12-22", "barba"))).toBe("SERVICE");
    expect(reason(ask(state({ usages: used(4) })))).toBe("NO_BALANCE");
    expect(reason(ask(state(), "2026-12-15"))).toBe("NOT_STARTED");
    expect(reason(ask(state({ endedAt: new Date() })))).toBe("ENDED");
  });

  it("desconta do mês do atendimento, e não do mês em que foi marcado", () => {
    const result = ask(state({ usages: used(4) }), "2027-01-20");
    expect(result.covered && result.periodStart).toEqual(date("2027-01-20"));
  });

  it("benefício semanal conta de segunda a domingo", () => {
    const weekly = state({
      terms: [
        term({ benefits: [benefit("b1", { quantity: 1, period: "WEEK" })] }),
      ],
      usages: used(1, "2026-12-21"),
    });
    expect(reason(ask(weekly, "2026-12-23"))).toBe("NO_BALANCE");
    expect(ask(weekly, "2026-12-28").covered).toBe(true);
  });

  it("usa primeiro o benefício à vontade", () => {
    const result = ask(
      state({
        terms: [
          term({
            benefits: [
              benefit("b1"),
              benefit("b2", {
                allServices: true,
                services: [],
                quantity: null,
              }),
            ],
          }),
        ],
      }),
    );
    expect(result.covered && result.benefit.id).toBe("b2");
  });

  it("suspenso não cobre horário novo, mas o já marcado continua", () => {
    const late = state({
      cycles: [
        { ...state().cycles[0], payment: payment({ status: "PENDING" }) },
      ],
    });
    const question = {
      serviceId: "corte",
      date: date("2026-12-28"),
      today: date("2026-12-26"),
    };
    expect(reason(coverageOf(late, question))).toBe("SUSPENDED");
    expect(coverageOf(late, question, { ignorePayment: true }).covered).toBe(
      true,
    );
  });

  it("cancelada: vale até o último dia", () => {
    const ending = state({
      cancelledAt: new Date(),
      endDate: date("2027-01-19"),
    });
    expect(ask(ending, "2027-01-19").covered).toBe(true);
    expect(reason(ask(ending, "2027-01-20"))).toBe("ENDED");
  });
});

it("balanceOf separa o usado (falta inclusive) do reservado", () => {
  const current = state({
    usages: [...used(1), ...used(1, "2026-12-20", "NO_SHOW")],
  });
  expect(
    balanceOf(current, current.terms[0].benefits[0], date("2026-12-22")),
  ).toMatchObject({ used: 1, scheduled: 1, remaining: 2, label: "Corte" });
});

describe("statusOf", () => {
  const pending = state({
    cycles: [{ ...state().cycles[0], payment: payment({ status: "PENDING" }) }],
  });
  const on = (current: ClubState, day: string) => statusOf(current, date(day));

  it("em dia no vencimento, atrasada na tolerância e depois suspensa", () => {
    expect(on(pending, "2026-12-20")).toBe("ACTIVE");
    expect(on(pending, "2026-12-21")).toBe("LATE");
    expect(on(pending, "2026-12-25")).toBe("LATE");
    expect(on(pending, "2026-12-26")).toBe("SUSPENDED");
  });

  it("respeita a tolerância da empresa", () => {
    const strict = {
      ...pending,
      company: { ...pending.company, clubSettings: { toleranceDays: 0 } },
    };
    expect(on(strict, "2026-12-21")).toBe("SUSPENDED");
  });

  it("adiantado sem baixa aguarda pagamento", () => {
    const upfront = term({
      billing: "UPFRONT",
      payment: payment({ status: "PENDING", dueDate: null }),
    });
    expect(on(state({ terms: [upfront], cycles: [] }), "2027-03-01")).toBe(
      "AWAITING_PAYMENT",
    );
  });
});
