import {
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import { coverageOf } from "./club-coverage";
import { ClubUsageService } from "./club-usage.service";

// A decisão tem testes próprios (club-coverage.spec); aqui importa o que se grava.
vi.mock("./club-coverage", async (original) => ({
  ...(await original<object>()),
  coverageOf: vi.fn(),
}));

const covered = {
  covered: true,
  benefit: { id: "benefit-1" },
  periodStart: new Date("2027-01-05"),
  commissionPercent: 80,
};
const refused = { covered: false, reason: "NO_BALANCE", benefit: null };

describe("ClubUsageService: créditos na agenda", () => {
  const tx = {
    clubSubscription: { findFirst: vi.fn() },
    payment: { count: vi.fn() },
    clubUsage: {
      create: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
  };
  const service = new ClubUsageService();
  const db = tx as never;
  const appointment = {
    id: "appointment-1",
    companyId: "company-1",
    clientId: "client-1",
    serviceId: "service-1",
    startAt: new Date("2027-01-12T13:00:00Z"),
  };
  const admin = { id: "user-1", type: "ADMIN" as const };
  const staff = { id: "user-2", type: "PROFESSIONAL" as const };

  let lock: MockInstance;

  beforeEach(() => {
    vi.clearAllMocks();
    tx.clubSubscription.findFirst.mockResolvedValue({ id: "sub-1" });
    tx.payment.count.mockResolvedValue(0);
    lock = vi.spyOn(service, "lock").mockResolvedValue({
      company: { timezone: "America/Sao_Paulo" },
      terms: [{ validFrom: new Date("2027-01-01"), commissionPercent: 70 }],
    } as never);
    vi.mocked(coverageOf).mockReturnValue(covered as never);
  });

  it("sem escolha e coberto: reserva o crédito", async () => {
    await service.apply(db, appointment, undefined, undefined);
    expect(lock).toHaveBeenCalledWith(tx, "sub-1");
    expect(tx.clubUsage.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: "sub-1",
        appointmentId: "appointment-1",
        benefitId: "benefit-1",
        periodStart: covered.periodStart,
        commissionPercent: 80,
      },
    });
  });

  it("sem escolha e fora da cobertura: vira cobrança comum", async () => {
    vi.mocked(coverageOf).mockReturnValue(refused as never);
    await service.apply(db, appointment, undefined, undefined);
    expect(tx.clubUsage.create).not.toHaveBeenCalled();
  });

  it("escolheu usar, mas o saldo acabou: 409, sem cobrar calado", async () => {
    vi.mocked(coverageOf).mockReturnValue(refused as never);
    await expect(service.apply(db, appointment, "USE", admin)).rejects.toThrow(
      "não há mais saldo",
    );
  });

  it("cobrar à parte não toca na assinatura", async () => {
    await service.apply(db, appointment, "CHARGE", admin);
    expect(lock).not.toHaveBeenCalled();
    expect(tx.clubUsage.create).not.toHaveBeenCalled();
  });

  it("liberar registra quem liberou e não gasta saldo", async () => {
    await service.apply(db, appointment, "RELEASE", admin);
    expect(tx.clubUsage.create).toHaveBeenCalledWith({
      data: {
        subscriptionId: "sub-1",
        appointmentId: "appointment-1",
        commissionPercent: 70,
        releasedById: "user-1",
      },
    });
  });

  it("só o administrador libera", async () => {
    await expect(
      service.apply(db, appointment, "RELEASE", staff),
    ).rejects.toThrow(ForbiddenException);
  });

  it("já cobrado: recusa a escolha e, sem escolha, não duplica", async () => {
    tx.payment.count.mockResolvedValue(1);
    await expect(service.apply(db, appointment, "USE", admin)).rejects.toThrow(
      ConflictException,
    );
    await service.apply(db, appointment, undefined, undefined);
    expect(tx.clubUsage.create).not.toHaveBeenCalled();
  });

  describe("reapply", () => {
    it("quem usava crédito confere de novo", async () => {
      tx.clubUsage.findUnique.mockResolvedValue({ id: "u-1", benefitId: "b" });
      await service.reapply(db, appointment, { sameClient: true });
      expect(tx.clubUsage.delete).toHaveBeenCalledWith({
        where: { id: "u-1" },
      });
      expect(tx.clubUsage.create).toHaveBeenCalled();
    });

    it.each([[null], [{ id: "u-1", benefitId: null }]])(
      "cobrado ou liberado continua como está (%j)",
      async (usage) => {
        tx.clubUsage.findUnique.mockResolvedValue(usage);
        await service.reapply(db, appointment, { sameClient: true });
        expect(tx.clubUsage.delete).not.toHaveBeenCalled();
        expect(tx.clubUsage.create).not.toHaveBeenCalled();
      },
    );

    it("outro cliente: vale o clube dele", async () => {
      tx.clubUsage.findUnique.mockResolvedValue({ id: "u-1", benefitId: null });
      await service.reapply(db, appointment, { sameClient: false });
      expect(tx.clubUsage.delete).toHaveBeenCalled();
      expect(tx.clubUsage.create).toHaveBeenCalled();
    });
  });

  describe("returnCredit", () => {
    const usage = {
      id: "u-1",
      benefitId: "b",
      returnedAt: null,
      appointment: { status: "NO_SHOW" },
    };
    const run = () => service.returnCredit(db, "a-1", "company-1", "user-1");

    it("devolve o crédito da falta e registra quem", async () => {
      tx.clubUsage.findFirst.mockResolvedValue(usage);
      await run();
      expect(tx.clubUsage.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ returnedById: "user-1" }) as unknown,
        }),
      );
    });

    it.each([
      [{ appointment: { status: "COMPLETED" } }, BadRequestException],
      [{ benefitId: null }, BadRequestException],
      [{ returnedAt: new Date() }, ConflictException],
    ])("recusa %j", async (extra, error) => {
      tx.clubUsage.findFirst.mockResolvedValue({ ...usage, ...extra });
      await expect(run()).rejects.toThrow(error);
      expect(tx.clubUsage.update).not.toHaveBeenCalled();
    });
  });
});
