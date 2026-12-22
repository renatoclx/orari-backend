import { BadRequestException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import type { PrismaService } from "../../prisma/prisma.service";
import type { CompanyService } from "../company/company.service";
import { CashFlowService } from "./cash-flow.service";

const TZ = "America/Sao_Paulo"; // UTC-3
// 03/12/2026, 12:00 em São Paulo.
const NOW = new Date("2026-12-03T15:00:00.000Z");
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);

type Where = Record<string, unknown>;
const sum = (amount: number | null, count = 0) => ({
  _sum: { amount: amount === null ? null : new Decimal(amount) },
  _count: { _all: count },
});

describe("CashFlowService", () => {
  const prismaMock = {
    payment: { findMany: vi.fn(), aggregate: vi.fn() },
    payable: { findMany: vi.fn(), aggregate: vi.fn() },
    expenseCategory: { findMany: vi.fn() },
    cashOpeningBalance: { findUnique: vi.fn(), upsert: vi.fn() },
  };
  const companyMock = { getTimeZone: vi.fn() };
  const service = new CashFlowService(
    prismaMock as unknown as PrismaService,
    companyMock as unknown as CompanyService,
  );
  const whereOf = (mock: ReturnType<typeof vi.fn>, status: string) =>
    (
      mock.mock.calls.find(
        ([args]) => (args as { where: Where }).where.status === status,
      )?.[0] as { where: Where }
    ).where;

  beforeEach(() => {
    vi.resetAllMocks();
    companyMock.getTimeZone.mockResolvedValue(TZ);
    prismaMock.payment.findMany.mockResolvedValue([]);
    prismaMock.payable.findMany.mockResolvedValue([]);
    prismaMock.payment.aggregate.mockResolvedValue(sum(null));
    prismaMock.payable.aggregate.mockResolvedValue(sum(null));
    prismaMock.expenseCategory.findMany.mockResolvedValue([]);
    prismaMock.cashOpeningBalance.findUnique.mockResolvedValue(null);
  });

  it("busca só PAID não excluídos pela data do pagamento e PENDING com vencimento de hoje em diante", async () => {
    await service.report({ view: "day", month: "2026-12" }, "c-1", NOW);

    expect(whereOf(prismaMock.payment.findMany, "PAID")).toEqual({
      companyId: "c-1",
      status: "PAID",
      deletedAt: null,
      paidAt: {
        gte: new Date("2026-12-01T03:00:00.000Z"),
        lt: new Date("2027-01-01T03:00:00.000Z"),
      },
    });
    expect(whereOf(prismaMock.payment.findMany, "PENDING")).toEqual({
      companyId: "c-1",
      status: "PENDING",
      deletedAt: null,
      dueDate: { gte: date("2026-12-03"), lte: date("2026-12-31") },
    });
    expect(whereOf(prismaMock.payable.findMany, "PAID")).toEqual({
      companyId: "c-1",
      status: "PAID",
      paidAt: { gte: date("2026-12-01"), lte: date("2026-12-31") },
    });
    expect(whereOf(prismaMock.payable.findMany, "PENDING")).toEqual({
      companyId: "c-1",
      status: "PENDING",
      dueDate: { gte: date("2026-12-03"), lte: date("2026-12-31") },
    });
  });

  it("converte paidAt para o dia da empresa", async () => {
    prismaMock.payment.findMany.mockImplementation(
      ({ where }: { where: Where }) =>
        where.status === "PAID"
          ? [
              {
                // 22:30 de 30/11 em São Paulo.
                paidAt: new Date("2026-12-01T01:30:00.000Z"),
                amount: new Decimal(40),
                clientPlanId: null,
                productSaleId: null,
              },
            ]
          : [],
    );

    const result = await service.report(
      { view: "month", month: "2026-12" },
      "c-1",
      NOW,
    );

    const november = result.periods.find((p) => p.period === "2026-11")!;
    expect(november.inflows.appointments.realized).toBe("40.00");
    expect(result.periods).toHaveLength(12);
    expect(result.periods[0].period).toBe("2026-01");
  });

  it("mensalidade do clube entra como Clube, e não como atendimento", async () => {
    prismaMock.payment.findMany.mockImplementation(
      ({ where }: { where: Where }) =>
        where.status === "PAID"
          ? [
              {
                paidAt: new Date("2026-12-02T15:00:00.000Z"),
                amount: new Decimal(150),
                clientPlanId: null,
                productSaleId: null,
                clubSubscriptionId: "cs-1",
              },
            ]
          : [],
    );

    const result = await service.report(
      { view: "day", month: "2026-12" },
      "c-1",
      NOW,
    );

    const day = result.periods.find((p) => p.period === "2026-12-02")!;
    expect(day.inflows.clubs.realized).toBe("150.00");
    expect(day.inflows.appointments.realized).toBe("0.00");
  });

  it("mês futuro carrega o previsto até o início do intervalo", async () => {
    prismaMock.cashOpeningBalance.findUnique.mockResolvedValue({
      companyId: "c-1",
      amount: new Decimal(1000),
      startDate: date("2026-11-01"),
    });
    // Antes de janeiro: recebido 300, pago 100, a receber 50, a pagar 20.
    prismaMock.payment.aggregate.mockImplementation(
      ({ where }: { where: Where }) =>
        where.status === "PAID"
          ? sum(300)
          : (where.dueDate as Where | null)?.gte
            ? sum(50)
            : sum(null),
    );
    prismaMock.payable.aggregate.mockImplementation(
      ({ where }: { where: Where }) =>
        where.status === "PAID"
          ? sum(100)
          : (where.dueDate as Where | null)?.gte
            ? sum(20)
            : sum(null),
    );

    const result = await service.report(
      { view: "day", month: "2027-01" },
      "c-1",
      NOW,
    );

    expect(result.periods[0].openingBalance).toBe("1230.00");
    const forecastWhere = (
      prismaMock.payment.aggregate.mock.calls.find(
        ([args]) =>
          (args as { where: Where }).where.status === "PENDING" &&
          ((args as { where: Where }).where.dueDate as Where)?.gte,
      )?.[0] as { where: Where }
    ).where;
    expect(forecastWhere.dueDate).toEqual({
      gte: date("2026-12-03"),
      lt: date("2027-01-01"),
    });
  });

  it("pendências: atrasado, sem vencimento e a pagar atrasado", async () => {
    prismaMock.payment.aggregate.mockImplementation(
      ({ where }: { where: Where }) =>
        where.dueDate === null
          ? sum(30, 1)
          : (where.dueDate as Where | undefined)?.lt
            ? sum(120, 3)
            : sum(null),
    );
    prismaMock.payable.aggregate.mockImplementation(
      ({ where }: { where: Where }) =>
        (where.dueDate as Where | undefined)?.lt ? sum(45, 1) : sum(null),
    );

    const result = await service.report({}, "c-1", NOW);

    expect(result.pending).toEqual({
      overdueReceivable: { count: 3, amount: "120.00" },
      undatedReceivable: { count: 1, amount: "30.00" },
      overduePayable: { count: 1, amount: "45.00" },
    });
    expect(result.view).toBe("day");
    expect(result.month).toBe("2026-12");
    expect(result.today).toBe("2026-12-03");
    expect(result.opening).toBeNull();
  });

  it("categoria inativa com conta paga continua como linha", async () => {
    prismaMock.payable.findMany.mockImplementation(
      ({ where }: { where: Where }) =>
        where.status === "PAID"
          ? [
              {
                paidAt: date("2026-12-02"),
                amount: new Decimal(80),
                categoryId: "cat-old",
              },
            ]
          : [],
    );
    prismaMock.expenseCategory.findMany.mockResolvedValue([
      { id: "cat-old", name: "Aluguel antigo" },
    ]);

    const result = await service.report(
      { view: "day", month: "2026-12" },
      "c-1",
      NOW,
    );

    expect(result.categories).toEqual([
      { id: "cat-old", name: "Aluguel antigo" },
    ]);
    const args = prismaMock.expenseCategory.findMany.mock.calls[0][0] as {
      where: Where;
    };
    expect(args.where).toEqual({ companyId: "c-1", id: { in: ["cat-old"] } });
  });

  it("saldo inicial com data futura é recusado", async () => {
    await expect(
      service.saveOpening(
        { amount: 10, startDate: "2026-12-04" },
        "c-1",
        "u-1",
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.cashOpeningBalance.upsert).not.toHaveBeenCalled();
  });

  it("saldo inicial grava ou substitui pela empresa", async () => {
    prismaMock.cashOpeningBalance.upsert.mockResolvedValue({
      amount: new Decimal(-250.5),
      startDate: date("2026-12-01"),
    });

    const saved = await service.saveOpening(
      { amount: -250.5, startDate: "2026-12-01" },
      "c-1",
      "u-1",
      NOW,
    );

    const args = prismaMock.cashOpeningBalance.upsert.mock.calls[0][0] as {
      where: Where;
      create: Where;
    };
    expect(args.where).toEqual({ companyId: "c-1" });
    expect(args.create).toMatchObject({
      companyId: "c-1",
      amount: -250.5,
      startDate: date("2026-12-01"),
      updatedById: "u-1",
    });
    expect(saved).toEqual({ amount: "-250.50", startDate: "2026-12-01" });
  });
});
