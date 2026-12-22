import { describe, expect, it } from "vitest";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import {
  anchorFor,
  monthOf,
  monthsFrom,
  suggestedRefund,
  toDateKey,
  weekOf,
  type MonthRange,
} from "./club.calculations";

const date = (value: string) => new Date(`${value}T00:00:00Z`);
const range = ({ startDate, endDate }: MonthRange) =>
  `${toDateKey(startDate)}..${toDateKey(endDate)}`;

describe("mês da assinatura", () => {
  it("renova no dia da entrada", () => {
    expect(range(monthOf(date("2026-12-20"), date("2027-01-19")))).toBe(
      "2026-12-20..2027-01-19",
    );
    expect(range(monthOf(date("2026-12-20"), date("2027-01-20")))).toBe(
      "2027-01-20..2027-02-19",
    );
  });

  it("dia que não existe vira o último do mês, sem puxar os seguintes", () => {
    expect(
      monthsFrom(date("2027-01-31"), date("2027-01-31"), 3).map(range),
    ).toEqual([
      "2027-01-31..2027-02-27",
      "2027-02-28..2027-03-30",
      "2027-03-31..2027-04-29",
    ]);
  });

  it("continua do meio da sequência com o mesmo dia de renovação", () => {
    expect(
      monthsFrom(date("2027-01-31"), date("2027-02-28"), 2).map(range),
    ).toEqual(["2027-02-28..2027-03-30", "2027-03-31..2027-04-29"]);
  });

  it("recomeço em outro dia muda o dia da renovação", () => {
    const anchor = date("2027-01-31");
    expect(anchorFor(anchor, date("2027-02-28"))).toBe(anchor);
    expect(anchorFor(anchor, date("2027-03-08"))).toEqual(date("2027-03-08"));
  });
});

it("semana de segunda a domingo", () => {
  expect(range(weekOf(date("2026-12-27")))).toBe("2026-12-21..2026-12-27");
  expect(range(weekOf(date("2026-12-28")))).toBe("2026-12-28..2027-01-03");
});

it("devolução sugerida: pago menos meses usados a preço cheio, nunca negativa", () => {
  expect(
    suggestedRefund(new Decimal(1800), 3, new Decimal(170)).toFixed(2),
  ).toBe("1290.00");
  expect(
    suggestedRefund(new Decimal(1800), 11, new Decimal(170)).toFixed(2),
  ).toBe("0.00");
});
