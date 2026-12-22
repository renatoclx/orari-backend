import { BadRequestException, Injectable } from "@nestjs/common";
import { PayableStatus, PaymentStatus } from "../../../generated/prisma/enums";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import { dayString } from "../../common/time/report-period";
import { toZonedParts, zonedToUtc } from "../../common/time/time-zone";
import { PrismaService } from "../../prisma/prisma.service";
import { CompanyService } from "../company/company.service";
import {
  summarizeCashFlow,
  type CashFlowSummary,
  type CashFlowView,
  type InflowOrigin,
} from "./cash-flow-summary";
import type { CashFlowQueryDto } from "./dto/cash-flow-query.dto";
import type { OpeningBalanceDto } from "./dto/opening-balance.dto";

/** Quantidade e valor de um grupo de pendências. */
export interface PendingTotal {
  count: number;
  amount: string;
}

export interface CashFlowResponse extends CashFlowSummary {
  view: CashFlowView;
  /** Mês de referência, "aaaa-mm". */
  month: string;
  today: string;
  opening: { amount: string; startDate: string } | null;
  /** Categorias das saídas do intervalo (inclusive inativas), pelo nome. */
  categories: { id: string; name: string }[];
  /** Fora da linha do tempo: o que venceu sem pagamento e o que não tem vencimento. */
  pending: {
    overdueReceivable: PendingTotal;
    undatedReceivable: PendingTotal;
    overduePayable: PendingTotal;
  };
}

// Colunas de data (`@db.Date`) guardam o dia em UTC 00:00.
const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
const dayOfDate = (value: Date) => value.toISOString().slice(0, 10);

// Dia seguinte a "aaaa-mm-dd".
const nextDay = (day: string) => {
  const date = asDate(day);
  date.setUTCDate(date.getUTCDate() + 1);
  return dayOfDate(date);
};

// Mês "aaaa-mm" somado de `delta` meses.
const shiftMonth = (month: string, delta: number) => {
  const [year, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, m - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};

// Mesma regra do Relatório financeiro: pacote, venda de produtos,
// clube ou atendimento.
const originOf = (row: {
  clientPlanId: string | null;
  productSaleId: string | null;
  clubSubscriptionId: string | null;
}): InflowOrigin =>
  row.clientPlanId
    ? "packages"
    : row.productSaleId
      ? "products"
      : row.clubSubscriptionId
        ? "clubs"
        : "appointments";

const sumOf = (value: Decimal | null) => value ?? new Decimal(0);

/**
 * Fluxo de caixa: junta o que entrou (pagamentos) e o que saiu (contas a pagar),
 * pagos e previstos, com o saldo a partir do saldo inicial. Calculado na hora a
 * partir dos registros, para nunca divergir das telas de Pagamentos e Contas a
 * pagar (docs/business-rules/financeiro.md).
 */
@Injectable()
export class CashFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly companyService: CompanyService,
  ) {}

  async report(
    query: CashFlowQueryDto,
    companyId: string,
    now = new Date(),
  ): Promise<CashFlowResponse> {
    const timeZone = await this.companyService.getTimeZone(companyId);
    const today = dayString(toZonedParts(now, timeZone));
    const view = query.view ?? "day";
    const month = query.month ?? today.slice(0, 7);

    // Períodos: os dias do mês, ou os 12 meses que terminam nele.
    const firstMonth = view === "day" ? month : shiftMonth(month, -11);
    const startDay = `${firstMonth}-01`;
    const endDay = dayOfDate(
      new Date(asDate(`${shiftMonth(month, 1)}-01`).getTime() - 864e5),
    );
    const periods: string[] = [];
    if (view === "day") {
      for (let day = startDay; day <= endDay; day = nextDay(day))
        periods.push(day);
    } else {
      for (let i = 0; i < 12; i++) periods.push(shiftMonth(firstMonth, i));
    }

    // Instantes do intervalo no fuso da empresa (para `paidAt` dos pagamentos).
    const instant = (day: string) => {
      const [year, m, d] = day.split("-").map(Number);
      return zonedToUtc(
        { year, month: m, day: d, hours: 0, minutes: 0 },
        timeZone,
      );
    };
    // O previsto começa hoje: o vencido é pendência, não previsão.
    const forecastFrom = asDate(startDay > today ? startDay : today);

    const [received, receivable, paid, payable, opening] = await Promise.all([
      this.prisma.payment.findMany({
        where: {
          companyId,
          status: PaymentStatus.PAID,
          deletedAt: null,
          paidAt: { gte: instant(startDay), lt: instant(nextDay(endDay)) },
        },
        select: {
          paidAt: true,
          amount: true,
          clientPlanId: true,
          productSaleId: true,
          clubSubscriptionId: true,
        },
      }),
      this.prisma.payment.findMany({
        where: {
          companyId,
          status: PaymentStatus.PENDING,
          deletedAt: null,
          dueDate: { gte: forecastFrom, lte: asDate(endDay) },
        },
        select: {
          dueDate: true,
          amount: true,
          clientPlanId: true,
          productSaleId: true,
          clubSubscriptionId: true,
        },
      }),
      this.prisma.payable.findMany({
        where: {
          companyId,
          status: PayableStatus.PAID,
          paidAt: { gte: asDate(startDay), lte: asDate(endDay) },
        },
        select: { paidAt: true, amount: true, categoryId: true },
      }),
      this.prisma.payable.findMany({
        where: {
          companyId,
          status: PayableStatus.PENDING,
          dueDate: { gte: forecastFrom, lte: asDate(endDay) },
        },
        select: { dueDate: true, amount: true, categoryId: true },
      }),
      this.prisma.cashOpeningBalance.findUnique({ where: { companyId } }),
    ]);

    const openingStart = opening ? dayOfDate(opening.startDate) : null;
    const carried =
      opening && openingStart! < startDay
        ? await this.balanceBefore(
            companyId,
            opening.amount,
            openingStart!,
            startDay,
            today,
            instant,
          )
        : (opening?.amount ?? new Decimal(0));

    const summary = summarizeCashFlow({
      view,
      periods,
      today,
      opening: opening
        ? { amount: opening.amount, startDate: openingStart!, carried }
        : null,
      // O filtro garante paidAt e dueDate preenchidos.
      received: received.map((row) => ({
        date: dayString(toZonedParts(row.paidAt!, timeZone)),
        amount: row.amount,
        origin: originOf(row),
      })),
      receivable: receivable.map((row) => ({
        date: dayOfDate(row.dueDate!),
        amount: row.amount,
        origin: originOf(row),
      })),
      paid: paid.map((row) => ({
        date: dayOfDate(row.paidAt!),
        amount: row.amount,
        categoryId: row.categoryId,
      })),
      payable: payable.map((row) => ({
        date: dayOfDate(row.dueDate),
        amount: row.amount,
        categoryId: row.categoryId,
      })),
    });

    const categoryIds = [
      ...new Set(summary.periods.flatMap((p) => Object.keys(p.outflows))),
    ];
    const [categories, pending] = await Promise.all([
      categoryIds.length > 0
        ? this.prisma.expenseCategory.findMany({
            // Sem filtrar as inativas: a conta paga continua na planilha.
            where: { companyId, id: { in: categoryIds } },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
          })
        : Promise.resolve([]),
      this.pending(companyId, asDate(today)),
    ]);

    return {
      view,
      month,
      today,
      opening: opening
        ? { amount: opening.amount.toFixed(2), startDate: openingStart! }
        : null,
      ...summary,
      categories,
      pending,
    };
  }

  /**
   * Saldo no começo de `startDay`: o saldo inicial mais o que foi pago e
   * recebido desde a data dele e, se o intervalo está no futuro, o previsto de
   * hoje até a véspera do intervalo.
   */
  private async balanceBefore(
    companyId: string,
    amount: Decimal,
    openingStart: string,
    startDay: string,
    today: string,
    instant: (day: string) => Date,
  ): Promise<Decimal> {
    const forecastWindow =
      startDay > today ? { gte: asDate(today), lt: asDate(startDay) } : null;
    const [paidIn, paidOut, dueIn, dueOut] = await Promise.all([
      this.prisma.payment.aggregate({
        where: {
          companyId,
          status: PaymentStatus.PAID,
          deletedAt: null,
          paidAt: { gte: instant(openingStart), lt: instant(startDay) },
        },
        _sum: { amount: true },
      }),
      this.prisma.payable.aggregate({
        where: {
          companyId,
          status: PayableStatus.PAID,
          paidAt: { gte: asDate(openingStart), lt: asDate(startDay) },
        },
        _sum: { amount: true },
      }),
      forecastWindow
        ? this.prisma.payment.aggregate({
            where: {
              companyId,
              status: PaymentStatus.PENDING,
              deletedAt: null,
              dueDate: forecastWindow,
            },
            _sum: { amount: true },
          })
        : null,
      forecastWindow
        ? this.prisma.payable.aggregate({
            where: {
              companyId,
              status: PayableStatus.PENDING,
              dueDate: forecastWindow,
            },
            _sum: { amount: true },
          })
        : null,
    ]);
    return amount
      .plus(sumOf(paidIn._sum.amount))
      .minus(sumOf(paidOut._sum.amount))
      .plus(sumOf(dueIn?._sum.amount ?? null))
      .minus(sumOf(dueOut?._sum.amount ?? null));
  }

  // Pendências de qualquer data: atrasados e cobranças sem vencimento.
  private async pending(companyId: string, today: Date) {
    const total = (result: {
      _count: { _all: number };
      _sum: { amount: Decimal | null };
    }): PendingTotal => ({
      count: result._count._all,
      amount: sumOf(result._sum.amount).toFixed(2),
    });
    const aggregate = {
      _count: { _all: true },
      _sum: { amount: true },
    } as const;
    const [overdueReceivable, undatedReceivable, overduePayable] =
      await Promise.all([
        this.prisma.payment.aggregate({
          where: {
            companyId,
            status: PaymentStatus.PENDING,
            deletedAt: null,
            dueDate: { lt: today },
          },
          ...aggregate,
        }),
        this.prisma.payment.aggregate({
          where: {
            companyId,
            status: PaymentStatus.PENDING,
            deletedAt: null,
            dueDate: null,
          },
          ...aggregate,
        }),
        this.prisma.payable.aggregate({
          where: {
            companyId,
            status: PayableStatus.PENDING,
            dueDate: { lt: today },
          },
          ...aggregate,
        }),
      ]);
    return {
      overdueReceivable: total(overdueReceivable),
      undatedReceivable: total(undatedReceivable),
      overduePayable: total(overduePayable),
    };
  }

  /** Grava ou substitui o saldo inicial da empresa (data: hoje ou antes). */
  async saveOpening(
    dto: OpeningBalanceDto,
    companyId: string,
    userId: string,
    now = new Date(),
  ): Promise<{ amount: string; startDate: string }> {
    const timeZone = await this.companyService.getTimeZone(companyId);
    const today = dayString(toZonedParts(now, timeZone));
    if (dto.startDate > today) {
      throw new BadRequestException(
        "A data do saldo inicial não pode ser no futuro.",
      );
    }
    const data = {
      amount: dto.amount,
      startDate: asDate(dto.startDate),
      updatedById: userId,
    };
    const saved = await this.prisma.cashOpeningBalance.upsert({
      where: { companyId },
      create: { companyId, ...data },
      update: { ...data, updatedAt: now },
    });
    return {
      amount: new Decimal(saved.amount).toFixed(2),
      startDate: dayOfDate(saved.startDate),
    };
  }
}
