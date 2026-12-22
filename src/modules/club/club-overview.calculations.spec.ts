import { describe, expect, it } from "vitest";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import {
  averageVisits,
  daysAway,
  summarizeUsage,
  type UsageCycle,
} from "./club-overview.calculations";

const flex = { id: "flex", name: "Flex" };
const gold = { id: "gold", name: "Gold" };
const cycle = (patch: Partial<UsageCycle> = {}): UsageCycle => ({
  subscriptionId: "s1",
  club: flex,
  startDate: new Date("2027-01-10"),
  monthlyPrice: new Decimal(120),
  isPaid: true,
  ...patch,
});
const visit = (club = flex, price: number | null = 50, commission = 16) => ({
  club,
  price: price === null ? null : new Decimal(price),
  commission: new Decimal(commission),
});

describe("uso por clube", () => {
  it("dois meses do mesmo assinante na janela contam uma mensalidade só", () => {
    const [summary] = summarizeUsage(
      [
        cycle({
          startDate: new Date("2026-12-10"),
          monthlyPrice: new Decimal(100),
        }),
        cycle(),
      ],
      [visit(), visit()],
    );
    expect(summary).toEqual({
      clubId: "flex",
      clubName: "Flex",
      subscribers: 1,
      paid: "120.00",
      visits: 2,
      regularValue: "100.00",
      visitsWithoutPrice: 0,
      commissions: "32.00",
      commissionsAbovePaid: false,
    });
  });

  it("o mês em aberto não entra: vale o último pago", () => {
    const [summary] = summarizeUsage(
      [
        cycle({
          startDate: new Date("2026-12-10"),
          monthlyPrice: new Decimal(100),
        }),
        cycle({ isPaid: false }),
      ],
      [],
    );
    expect(summary.paid).toBe("100.00");
  });

  it("avisa só quando a comissão passa do que foi pago", () => {
    const four = [16, 16, 16, 73].map((value) => visit(flex, 50, value));
    expect(summarizeUsage([cycle()], four)[0].commissionsAbovePaid).toBe(true);
    // Usar mais do que pagou, sozinho, não acende o aviso.
    const [heavy] = summarizeUsage(
      [cycle()],
      [visit(flex, 200, 40), visit(flex, 200, 40)],
    );
    expect(heavy).toMatchObject({
      regularValue: "400.00",
      commissionsAbovePaid: false,
    });
  });

  it("serviço sem preço fica fora do valor, e o maior uso vem primeiro", () => {
    const result = summarizeUsage(
      [cycle(), cycle({ subscriptionId: "s2", club: gold })],
      [visit(flex, null), visit(gold)],
    );
    expect(result.map((club) => club.clubId)).toEqual(["gold", "flex"]);
    expect(result[1]).toMatchObject({
      visits: 1,
      visitsWithoutPrice: 1,
      regularValue: "0.00",
    });
  });
});

it("média de visitas com uma casa, e nula sem assinante", () => {
  expect(averageVisits(7, 3)).toBe(2.3);
  expect(averageVisits(0, 0)).toBeNull();
});

describe("quem está sumindo", () => {
  const today = new Date("2027-03-01");
  const base = {
    startDate: new Date("2026-12-01"),
    lastVisit: new Date("2027-01-30"),
    hasUpcoming: false,
  };

  it("conta da última visita, ou da entrada de quem nunca veio", () => {
    expect(daysAway(base, today)).toBe(30);
    expect(daysAway({ ...base, lastVisit: null }, today)).toBe(90);
  });

  it("não entra quem veio há pouco, acabou de assinar ou tem horário", () => {
    expect(
      daysAway({ ...base, lastVisit: new Date("2027-01-31") }, today),
    ).toBeNull();
    expect(
      daysAway(
        { ...base, startDate: new Date("2027-02-10"), lastVisit: null },
        today,
      ),
    ).toBeNull();
    expect(daysAway({ ...base, hasUpcoming: true }, today)).toBeNull();
  });
});
