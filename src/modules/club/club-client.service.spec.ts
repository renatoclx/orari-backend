import { NotFoundException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import { ClubClientService } from "./club-client.service";

const NOW = new Date("2026-12-22T15:00:00Z");
const date = (value: string) => new Date(`${value}T00:00:00Z`);
const page = { page: 2, limit: 10 };

describe("ClubClientService", () => {
  const prisma = {
    clubSubscription: { findFirst: vi.fn() },
    clubUsage: { findMany: vi.fn(), count: vi.fn() },
    payment: { findMany: vi.fn(), count: vi.fn() },
    $transaction: (queries: Promise<unknown>[]) => Promise.all(queries),
  };
  const company = { getTimeZone: vi.fn() };
  const people = { findDetail: vi.fn() };
  const subscriptions = { findOne: vi.fn() };
  const service = new ClubClientService(
    prisma as never,
    company as never,
    people as never,
    subscriptions as never,
  );

  beforeEach(() => {
    vi.resetAllMocks();
    company.getTimeZone.mockResolvedValue("America/Sao_Paulo");
    prisma.clubSubscription.findFirst.mockResolvedValue(null);
    prisma.clubUsage.findMany.mockResolvedValue([]);
  });

  it("cliente de outra empresa: 404 nas três rotas, sem consultar o clube", async () => {
    people.findDetail.mockRejectedValue(new NotFoundException());
    for (const call of [
      service.summary("client", "company"),
      service.visits("client", page, "company"),
      service.payments("client", page, "company"),
    ]) {
      await expect(call).rejects.toThrow(NotFoundException);
    }
    expect(people.findDetail).toHaveBeenCalledWith("client", "company");
    expect(prisma.clubUsage.findMany).not.toHaveBeenCalled();
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
  });

  it("nunca assinou: sem assinatura e frequência zerada", async () => {
    const result = await service.summary("client", "company", NOW);
    expect(result.subscription).toBeNull();
    expect(result.attendance).toMatchObject({
      visits: 0,
      noShows: 0,
      released: 0,
      averageIntervalDays: null,
      lastVisitAt: null,
    });
    expect(result.attendance.byMonth).toHaveLength(6);
  });

  it("soma visitas, faltas e liberados; a falta não é visita", async () => {
    const usage = (startAt: string, status: string, releasedById?: string) => ({
      releasedById: releasedById ?? null,
      appointment: { startAt: new Date(startAt), status },
    });
    prisma.clubSubscription.findFirst.mockResolvedValue({ id: "sub" });
    subscriptions.findOne.mockResolvedValue({ id: "sub" });
    prisma.clubUsage.findMany.mockResolvedValue([
      usage("2026-12-15T13:00:00Z", "COMPLETED", "user"),
      usage("2026-12-01T13:00:00Z", "COMPLETED"),
      usage("2026-12-20T13:00:00Z", "NO_SHOW", "user"),
    ]);
    const result = await service.summary("client", "company", NOW);
    expect(subscriptions.findOne).toHaveBeenCalledWith("sub", "company", NOW);
    expect(result).toMatchObject({
      subscription: { id: "sub" },
      attendance: {
        visits: 2,
        noShows: 1,
        released: 1,
        averageIntervalDays: 14,
        lastVisitAt: new Date("2026-12-15T13:00:00Z"),
      },
    });
  });

  it("visitas: achata o agendamento e pagina", async () => {
    const appointment = {
      startAt: NOW,
      status: "NO_SHOW",
      service: { id: "s", name: "Corte" },
      professional: { id: "p", name: "Bruno" },
    };
    prisma.clubUsage.findMany.mockResolvedValue([
      { appointmentId: "a", appointment, releasedBy: null, returnedAt: NOW },
    ]);
    prisma.clubUsage.count.mockResolvedValue(11);
    expect(await service.visits("client", page, "company")).toEqual({
      items: [
        {
          appointmentId: "a",
          ...appointment,
          releasedBy: null,
          returnedAt: NOW,
        },
      ],
      total: 11,
      page: 2,
      limit: 10,
    });
    expect(prisma.clubUsage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 10 }),
    );
  });

  it("pagamentos: o adiantado cobre do primeiro ao último mês; sem baixa, sem período", async () => {
    const term = { billing: "UPFRONT", months: 2, club: { name: "Gold" } };
    const base = { status: "PAID", dueDate: null, paidAt: NOW, clubTerm: term };
    prisma.payment.findMany.mockResolvedValue([
      {
        ...base,
        id: "started",
        amount: new Decimal(300),
        clubCycles: [
          { startDate: date("2026-12-01"), endDate: date("2026-12-31"), term },
          { startDate: date("2027-01-01"), endDate: date("2027-01-31"), term },
        ],
      },
      {
        ...base,
        id: "waiting",
        status: "PENDING",
        paidAt: null,
        amount: new Decimal(300),
        clubCycles: [],
      },
    ]);
    prisma.payment.count.mockResolvedValue(2);
    const { items } = await service.payments("client", page, "company");
    expect(items[0]).toEqual({
      id: "started",
      clubName: "Gold",
      billing: "UPFRONT",
      months: 2,
      amount: "300.00",
      status: "PAID",
      dueDate: null,
      paidAt: NOW,
      periodStart: "2026-12-01",
      periodEnd: "2027-01-31",
    });
    expect(items[1]).toMatchObject({
      clubName: "Gold",
      periodStart: null,
      periodEnd: null,
    });
  });
});
