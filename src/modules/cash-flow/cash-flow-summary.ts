import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";

/** Visão do fluxo: um período por dia (de um mês) ou por mês (de 12 meses). */
export type CashFlowView = "day" | "month";

/** De onde veio a entrada (mesma regra do Relatório financeiro). */
export type InflowOrigin = "appointments" | "packages" | "products" | "clubs";

const ORIGINS: InflowOrigin[] = [
  "appointments",
  "packages",
  "products",
  "clubs",
];

/** Lançamento já no dia do calendário da empresa ("aaaa-mm-dd"). */
export interface DatedAmount {
  date: string;
  amount: Decimal;
}

export interface SummaryInput {
  view: CashFlowView;
  /** Chaves dos períodos, em ordem: "aaaa-mm-dd" (day) ou "aaaa-mm" (month). */
  periods: string[];
  /** Hoje, no fuso da empresa ("aaaa-mm-dd"). */
  today: string;
  /**
   * Saldo inicial. `carried`: saldo no começo do 1º dia do intervalo, já com
   * tudo o que houve antes dele (vale quando `startDate` é antes do intervalo).
   */
  opening: { amount: Decimal; startDate: string; carried: Decimal } | null;
  /** Entradas pagas (pela data do pagamento). */
  received: (DatedAmount & { origin: InflowOrigin })[];
  /** Entradas previstas (pendentes com vencimento de hoje em diante). */
  receivable: (DatedAmount & { origin: InflowOrigin })[];
  /** Saídas pagas. */
  paid: (DatedAmount & { categoryId: string })[];
  /** Saídas previstas. */
  payable: (DatedAmount & { categoryId: string })[];
}

/** Valor de uma linha da planilha num período: o pago e o previsto. */
export interface Split {
  realized: string;
  forecast: string;
}

export interface CashFlowPeriod {
  period: string;
  /** Inteiro no futuro (começa depois de hoje). */
  forecast: boolean;
  /** Realizado + previsto do período. */
  inflow: string;
  outflow: string;
  net: string;
  /** Nulos antes da data do saldo inicial (ou sem saldo inicial). */
  openingBalance: string | null;
  closingBalance: string | null;
  inflows: Record<InflowOrigin, Split>;
  /** Por categoria de despesa; só as que tiveram valor no período. */
  outflows: Record<string, Split>;
}

export interface CashFlowSummary {
  periods: CashFlowPeriod[];
  totals: {
    inflow: string;
    outflow: string;
    net: string;
    openingBalance: string | null;
    closingBalance: string | null;
  };
}

type Sums = { realized: Decimal; forecast: Decimal };
const zero = (): Sums => ({
  realized: new Decimal(0),
  forecast: new Decimal(0),
});
const split = (sums: Sums): Split => ({
  realized: sums.realized.toFixed(2),
  forecast: sums.forecast.toFixed(2),
});

// Último dia do mês "aaaa-mm" (o dia 0 do mês seguinte).
const lastDayOf = (month: string) => {
  const [year, m] = month.split("-").map(Number);
  const day = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, "0")}`;
};

/**
 * Monta o fluxo de caixa (função pura): entradas por origem e saídas por
 * categoria em cada período, o pago e o previsto, e o saldo a partir do saldo
 * inicial. As datas já chegam no calendário da empresa.
 */
export function summarizeCashFlow(input: SummaryInput): CashFlowSummary {
  const { view, periods, today, opening } = input;
  const keyOf = (date: string) => (view === "day" ? date : date.slice(0, 7));
  const bounds = (period: string) =>
    view === "day"
      ? { start: period, end: period }
      : { start: `${period}-01`, end: lastDayOf(period) };

  const slots = new Map(
    periods.map((period) => [
      period,
      {
        inflows: Object.fromEntries(ORIGINS.map((o) => [o, zero()])) as Record<
          InflowOrigin,
          Sums
        >,
        outflows: new Map<string, Sums>(),
        // Lançamentos com sinal, para o saldo do período em que o saldo
        // inicial começa no meio (só conta o que vem a partir da data).
        moves: [] as { date: string; signed: Decimal }[],
      },
    ]),
  );

  const add = (
    items: (DatedAmount & { origin?: InflowOrigin; categoryId?: string })[],
    kind: "realized" | "forecast",
    direction: 1 | -1,
  ) => {
    for (const item of items) {
      const slot = slots.get(keyOf(item.date));
      if (!slot) continue;
      if (item.origin) {
        const sums = slot.inflows[item.origin];
        sums[kind] = sums[kind].plus(item.amount);
      } else if (item.categoryId) {
        const sums = slot.outflows.get(item.categoryId) ?? zero();
        sums[kind] = sums[kind].plus(item.amount);
        slot.outflows.set(item.categoryId, sums);
      }
      slot.moves.push({
        date: item.date,
        signed: item.amount.times(direction),
      });
    }
  };
  add(input.received, "realized", 1);
  add(input.receivable, "forecast", 1);
  add(input.paid, "realized", -1);
  add(input.payable, "forecast", -1);

  const total = (list: Sums[]) =>
    list.reduce(
      (sum, item) => sum.plus(item.realized).plus(item.forecast),
      new Decimal(0),
    );

  // O saldo corre do começo do intervalo quando o saldo inicial é anterior a ele.
  let running: Decimal | null =
    opening &&
    periods.length > 0 &&
    opening.startDate <= bounds(periods[0]).start
      ? opening.carried
      : null;
  const totals = { inflow: new Decimal(0), outflow: new Decimal(0) };

  const result = periods.map((period): CashFlowPeriod => {
    const slot = slots.get(period)!;
    const { start, end } = bounds(period);
    const inflow = total(Object.values(slot.inflows));
    const outflow = total([...slot.outflows.values()]);
    const net = inflow.minus(outflow);
    totals.inflow = totals.inflow.plus(inflow);
    totals.outflow = totals.outflow.plus(outflow);

    let openingBalance: Decimal | null = null;
    let closingBalance: Decimal | null = null;
    if (running !== null) {
      openingBalance = running;
      running = running.plus(net);
      closingBalance = running;
    } else if (
      opening &&
      opening.startDate >= start &&
      opening.startDate <= end
    ) {
      // O saldo inicial começa dentro deste período: só o que vem a partir dele.
      if (opening.startDate === start) openingBalance = opening.amount;
      running = slot.moves
        .filter((move) => move.date >= opening.startDate)
        .reduce((sum, move) => sum.plus(move.signed), opening.amount);
      closingBalance = running;
    }

    return {
      period,
      forecast: start > today,
      inflow: inflow.toFixed(2),
      outflow: outflow.toFixed(2),
      net: net.toFixed(2),
      openingBalance: openingBalance?.toFixed(2) ?? null,
      closingBalance: closingBalance?.toFixed(2) ?? null,
      inflows: Object.fromEntries(
        ORIGINS.map((origin) => [origin, split(slot.inflows[origin])]),
      ) as Record<InflowOrigin, Split>,
      outflows: Object.fromEntries(
        [...slot.outflows].map(([id, sums]) => [id, split(sums)]),
      ),
    };
  });

  return {
    periods: result,
    totals: {
      inflow: totals.inflow.toFixed(2),
      outflow: totals.outflow.toFixed(2),
      net: totals.inflow.minus(totals.outflow).toFixed(2),
      openingBalance: result[0]?.openingBalance ?? null,
      closingBalance: result.at(-1)?.closingBalance ?? null,
    },
  };
}
