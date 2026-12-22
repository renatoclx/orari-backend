import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import { NotFoundException } from "@nestjs/common";
import { periodOf } from "../../common/time/report-period";
import type { PrismaService } from "../../prisma/prisma.service";
import type { CompanyService } from "../company/company.service";
import {
  clientPaidFor,
  clubRate,
  commissionAmount,
  commissionBase,
  packageSessionValue,
} from "./commission.calculations";
import type { CommissionAdvanceService } from "./commission-advance.service";
import { CommissionService } from "./commission.service";

const d = (value: number | string) => new Decimal(value);
const paid = (amount: number, status = "PAID", deletedAt: Date | null = null) =>
  ({ amount: d(amount), status, deletedAt }) as never;

describe("contas da comissão", () => {
  it("sessão do pacote: total ÷ sessões geradas, em duas casas", () => {
    expect(packageSessionValue(d(480), 24).toFixed(2)).toBe("20.00");
    expect(packageSessionValue(d(100), 3).toFixed(2)).toBe("33.33");
    expect(packageSessionValue(d(100), 0).toFixed(2)).toBe("0.00");
  });

  it("base: pacote, pagamento ativo ou o preço do serviço", () => {
    expect(
      commissionBase({ payment: null, clientPlanId: "cp" }, d(80), d(20)),
    ).toEqual(d(20));
    expect(
      commissionBase({ payment: paid(70), clientPlanId: null }, d(80), null),
    ).toEqual(d(70));
    // Sem pagamento (avulso a cobrar na comanda) ou com ele cancelado/excluído.
    for (const payment of [
      null,
      paid(70, "CANCELLED"),
      paid(70, "PAID", new Date()),
    ]) {
      expect(
        commissionBase({ payment, clientPlanId: null }, d(80), null),
      ).toEqual(d(80));
    }
    expect(
      commissionBase({ payment: null, clientPlanId: null }, null, null),
    ).toEqual(d(0));
  });

  it("valor: percentual arredondado ou fixo", () => {
    expect(commissionAmount("PERCENT", d(40), d(80)).toFixed(2)).toBe("32.00");
    expect(commissionAmount("PERCENT", d(33.33), d(10)).toFixed(2)).toBe(
      "3.33",
    );
    expect(commissionAmount("PERCENT", d(12.5), d(0.1)).toFixed(2)).toBe(
      "0.01",
    );
    expect(commissionAmount("FIXED", d(15), d(80)).toFixed(2)).toBe("15.00");
  });
});

describe("CommissionService.generatePending", () => {
  const since = new Date("2026-11-10T12:00:00Z");
  const prismaMock = {
    service: { findMany: vi.fn() },
    people: { findMany: vi.fn() },
    appointment: { findMany: vi.fn(), count: vi.fn() },
    commission: { createMany: vi.fn() },
    // Agendas "a combinar" da contratação (aulas previstas); sem nenhuma.
    recurringAppointment: { findMany: vi.fn() },
  };
  const service = new CommissionService(
    prismaMock as unknown as PrismaService,
    {} as CompanyService,
    {} as CommissionAdvanceService,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.service.findMany.mockResolvedValue([
      {
        id: "s-1",
        companyId: "c-1",
        price: d(80),
        commissionType: "PERCENT",
        commissionValue: d(40),
        commissionSince: since,
      },
    ]);
    prismaMock.appointment.count.mockResolvedValue(24);
    prismaMock.recurringAppointment.findMany.mockResolvedValue([]);
    prismaMock.people.findMany.mockResolvedValue([
      { id: "p-1", commissionSince: null },
    ]);
    prismaMock.commission.createMany.mockImplementation(
      (args: { data: unknown[] }) =>
        Promise.resolve({ count: args.data.length }),
    );
  });

  it("só concluídos, depois do commissionSince e sem comissão", async () => {
    prismaMock.appointment.findMany.mockResolvedValue([]);
    await service.generatePending();
    expect(
      (prismaMock.appointment.findMany.mock.calls[0][0] as { where: object })
        .where,
    ).toEqual({
      serviceId: "s-1",
      professionalId: "p-1",
      status: "COMPLETED",
      endAt: { gte: since },
      commission: { is: null },
    });
    // Só os profissionais da empresa que recebem comissão.
    expect(prismaMock.people.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        companyId: "c-1",
        type: "PROFESSIONAL",
        receivesCommission: true,
      },
    });
    expect(prismaMock.commission.createMany).not.toHaveBeenCalled();
  });

  it("profissional que religou depois: vale a data dele", async () => {
    const later = new Date("2026-11-20T12:00:00Z");
    prismaMock.people.findMany.mockResolvedValue([
      { id: "p-1", commissionSince: later },
    ]);
    prismaMock.appointment.findMany.mockResolvedValue([]);
    await service.generatePending();
    expect(
      (
        prismaMock.appointment.findMany.mock.calls[0][0] as {
          where: { endAt: object };
        }
      ).where.endAt,
    ).toEqual({ gte: later });
  });

  it("pacote a combinar: a sessão vale o total pelas aulas previstas", async () => {
    prismaMock.appointment.findMany.mockResolvedValue([
      {
        id: "a-3",
        companyId: "c-1",
        professionalId: "p-1",
        payment: null,
        recurringAppointment: {
          clientPlanId: "cp-2",
          clientPlan: { totalAmount: d(480) },
        },
      },
    ]);
    // Nenhuma aula de dias fixos; a agenda a combinar prevê 24 aulas
    // (84 dias, 2 por semana).
    prismaMock.appointment.count.mockResolvedValue(0);
    prismaMock.recurringAppointment.findMany.mockResolvedValue([
      {
        startDate: new Date("2026-10-01"),
        endDate: new Date("2026-12-23"),
        weeklyQuota: 2,
      },
    ]);

    await service.generatePending();

    const { data } = prismaMock.commission.createMany.mock.calls[0][0] as {
      data: { baseAmount: Decimal }[];
    };
    expect(data[0].baseAmount.toFixed(2)).toBe("20.00");
  });

  it("grava base, regra e valor de avulso e de sessão de pacote", async () => {
    prismaMock.appointment.findMany.mockResolvedValue([
      {
        id: "a-1",
        companyId: "c-1",
        professionalId: "p-1",
        payment: paid(70),
        recurringAppointment: null,
      },
      {
        id: "a-2",
        companyId: "c-1",
        professionalId: "p-2",
        payment: null,
        recurringAppointment: {
          clientPlanId: "cp-1",
          clientPlan: { totalAmount: d(480) },
        },
      },
    ]);
    const created = await service.generatePending();

    expect(created).toBe(2);
    type Row = { appointmentId: string; baseAmount: Decimal; amount: Decimal };
    const { data, skipDuplicates } = prismaMock.commission.createMany.mock
      .calls[0][0] as { data: Row[]; skipDuplicates: boolean };
    expect(skipDuplicates).toBe(true);
    expect(
      data.map((row) => [
        row.appointmentId,
        row.baseAmount.toFixed(2),
        row.amount.toFixed(2),
      ]),
    ).toEqual([
      ["a-1", "70.00", "28.00"],
      ["a-2", "20.00", "8.00"],
    ]);
    // A contratação é contada uma vez só.
    expect(prismaMock.appointment.count).toHaveBeenCalledTimes(1);
    // As fixas contam as aulas geradas (só das agendas de dias fixos).
    expect(prismaMock.appointment.count).toHaveBeenCalledWith({
      where: {
        recurringAppointment: {
          clientPlanId: expect.any(String) as unknown,
          weeklyQuota: null,
        },
      },
    });
  });
});

describe("clubRate", () => {
  it("aplica o percentual do clube sobre a regra, inclusive a fixa", () => {
    expect(clubRate(d(40), d(80)).toFixed(2)).toBe("32.00");
    expect(clubRate(d(8), d(50)).toFixed(2)).toBe("4.00");
    expect(clubRate(d(40), d(0)).toFixed(2)).toBe("0.00");
  });

  it("fora do clube, a regra não muda", () => {
    expect(clubRate(d(40), null).toFixed(2)).toBe("40.00");
  });
});

describe("clientPaidFor", () => {
  it("avulso: a base inteira só com o pagamento PAID", () => {
    const base = d(10);
    expect(
      clientPaidFor({
        base,
        fromClub: false,
        payment: paid(10, "PAID"),
        plan: null,
      }),
    ).toEqual(base);
    expect(
      clientPaidFor({
        base,
        fromClub: false,
        payment: paid(10, "PENDING"),
        plan: null,
      }).toFixed(2),
    ).toBe("0.00");
    expect(
      clientPaidFor({
        base,
        fromClub: false,
        payment: null,
        plan: null,
      }).toFixed(2),
    ).toBe("0.00");
  });

  it("atendimento do clube: pago pela mensalidade", () => {
    const base = d(50);
    expect(
      clientPaidFor({ base, payment: null, plan: null, fromClub: true }),
    ).toEqual(base);
  });

  it("sessão de pacote: na proporção do que a contratação recebeu", () => {
    const base = d(20);
    expect(
      clientPaidFor({
        base,
        fromClub: false,
        payment: null,
        plan: { total: d(480), paid: d(240) },
      }).toFixed(2),
    ).toBe("10.00");
    // Pago a mais (ou tudo) não passa da base.
    expect(
      clientPaidFor({
        base,
        fromClub: false,
        payment: null,
        plan: { total: d(480), paid: d(500) },
      }).toFixed(2),
    ).toBe("20.00");
  });
});

describe("CommissionService: consulta", () => {
  const TZ = "America/Sao_Paulo";
  const NOW = new Date("2026-11-15T15:00:00Z");
  const november = periodOf(undefined, undefined, TZ, NOW);
  const prismaMock = {
    commission: { findMany: vi.fn(), count: vi.fn() },
    people: { findFirst: vi.fn(), findMany: vi.fn() },
  };
  const advanceMock = { openBalances: vi.fn() };
  const service = new CommissionService(
    prismaMock as unknown as PrismaService,
    { getTimeZone: vi.fn().mockResolvedValue(TZ) } as unknown as CompanyService,
    advanceMock as unknown as CommissionAdvanceService,
  );
  const camila = { id: "p-1", name: "Camila" };
  const davi = { id: "p-2", name: "Davi" };
  const row = (
    professional: { id: string; name: string },
    amount: number,
    payment: unknown,
  ) => ({
    id: `c-${amount}`,
    baseAmount: d(10),
    type: "PERCENT",
    rate: d(40),
    amount: d(amount),
    professional,
    appointment: {
      id: "a",
      startAt: NOW,
      client: { id: "cl", name: "Ana" },
      service: { id: "s", name: "Pilates" },
      payment,
      recurringAppointment: null,
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    advanceMock.openBalances.mockResolvedValue(new Map());
  });

  it("totais e por profissional, só a empresa e o período", async () => {
    prismaMock.commission.findMany.mockResolvedValue([
      row(camila, 4, paid(10, "PAID")),
      row(camila, 4, paid(10, "PENDING")),
      row(davi, 6, paid(10, "PAID")),
    ]);
    const result = await service.summary({}, "co-1", NOW);
    expect(
      (prismaMock.commission.findMany.mock.calls[0][0] as { where: object })
        .where,
    ).toEqual({
      companyId: "co-1",
      professionalId: undefined,
      appointment: { startAt: { gte: november.start, lt: november.end } },
    });
    expect(result).toEqual({
      count: 3,
      base: "30.00",
      amount: "14.00",
      clientPaid: "20.00",
      advanced: "0.00",
      toPay: "0.00",
      byProfessional: [
        {
          id: "p-1",
          name: "Camila",
          count: 2,
          base: "20.00",
          amount: "8.00",
          clientPaid: "10.00",
          advanced: "0.00",
          toPay: "0.00",
        },
        {
          id: "p-2",
          name: "Davi",
          count: 1,
          base: "10.00",
          amount: "6.00",
          clientPaid: "10.00",
          advanced: "0.00",
          toPay: "0.00",
        },
      ],
    });
  });

  it("em aberto: adiantado e a pagar; quem só tem saldo também entra", async () => {
    prismaMock.commission.findMany.mockResolvedValue([
      row(camila, 4, paid(10, "PAID")),
    ]);
    advanceMock.openBalances.mockResolvedValue(
      new Map([
        ["p-1", { commission: d(48), advanced: d(30) }],
        ["p-2", { commission: d(25), advanced: d(0) }],
      ]),
    );
    prismaMock.people.findMany = vi.fn().mockResolvedValue([davi]);
    const result = await service.summary({}, "co-1", NOW);
    expect(result).toMatchObject({ advanced: "30.00", toPay: "43.00" });
    expect(
      result.byProfessional.map((p) => [p.name, p.count, p.advanced, p.toPay]),
    ).toEqual([
      ["Camila", 1, "30.00", "18.00"],
      ["Davi", 0, "0.00", "25.00"],
    ]);
  });

  it("profissional de outra empresa: 404", async () => {
    prismaMock.people.findFirst.mockResolvedValue(null);
    await expect(
      service.list({ professionalId: "p-x", page: 1, limit: 10 }, "co-1", NOW),
    ).rejects.toThrow(NotFoundException);
    expect(prismaMock.commission.findMany).not.toHaveBeenCalled();
  });
});
