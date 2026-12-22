import { beforeEach, describe, expect, it, vi } from "vitest";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import type { Prisma } from "../../../generated/prisma/client";
import type { PrismaService } from "../../prisma/prisma.service";
import type { PaymentService } from "../payment/payment.service";
import { toDateKey } from "./club.calculations";
import { ClubLifecycleService } from "./club-lifecycle.service";
import type { ClubUsageService } from "./club-usage.service";

const date = (value: string) => new Date(`${value}T00:00:00Z`);

interface Cycle {
  startDate: Date;
  endDate: Date;
  termId: string;
  payment: Record<string, unknown>;
}

/** Assinatura em memória: o que o serviço grava volta na leitura seguinte. */
function setup(firstPayment: object, subscription: object = {}) {
  const payment = (id: string, dueDate: Date | null, extra: object) => ({
    id,
    amount: new Decimal(150),
    status: "PENDING",
    dueDate,
    paidAt: null,
    updatedAt: null,
    ...extra,
  });
  const state = {
    id: "s1",
    companyId: "c-1",
    startDate: date("2026-12-20"),
    anchorDate: date("2026-12-20"),
    endDate: null as Date | null,
    endedAt: null as Date | null,
    cancelledAt: null as Date | null,
    company: { timezone: "America/Sao_Paulo", clubSettings: null },
    terms: [
      {
        id: "t1",
        validFrom: date("2026-12-20"),
        billing: "MONTHLY",
        monthlyPrice: new Decimal(150),
        payment: null,
      },
    ],
    cycles: [
      {
        termId: "t1",
        startDate: date("2026-12-20"),
        endDate: date("2027-01-19"),
        payment: payment("p1", date("2026-12-20"), firstPayment),
      },
    ] as Cycle[],
    ...subscription,
  };
  const usage = {
    lock: vi.fn(() => Promise.resolve(state)),
    load: vi.fn(() => Promise.resolve(state)),
    detach: vi.fn().mockResolvedValue([]),
    reserve: vi.fn().mockResolvedValue([]),
  };
  let created = 1;
  const payments = {
    createForClub: vi.fn(() => Promise.resolve(`p${++created}`)),
  };
  const tx = {
    clubCycle: {
      create: ({ data }: { data: Cycle & { paymentId: string } }) => {
        state.cycles.push({
          ...data,
          payment: payment(data.paymentId, data.startDate, {}),
        });
        return Promise.resolve();
      },
    },
    clubSubscription: {
      update: ({ data }: { data: object }) => {
        Object.assign(state, data);
        return Promise.resolve();
      },
    },
  };
  const service = new ClubLifecycleService(
    {} as PrismaService,
    payments as unknown as PaymentService,
    usage as unknown as ClubUsageService,
  );
  const sync = (day: string) =>
    service.sync(
      tx as unknown as Prisma.TransactionClient,
      "s1",
      new Date(`${day}T15:00:00Z`),
    );
  const months = () => state.cycles.map((cycle) => toDateKey(cycle.startDate));
  return { state, payments, sync, months };
}

describe("ClubLifecycleService.sync", () => {
  beforeEach(() => vi.clearAllMocks());
  const paid = { status: "PAID", paidAt: date("2026-12-21") };

  it("abre o mês e a mensalidade na renovação, uma vez só", async () => {
    const { payments, sync, months } = setup(paid);
    await sync("2027-01-19");
    expect(months()).toEqual(["2026-12-20"]);
    await sync("2027-01-20");
    await sync("2027-01-20");
    expect(months()).toEqual(["2026-12-20", "2027-01-20"]);
    expect(payments.createForClub).toHaveBeenCalledTimes(1);
    expect(payments.createForClub).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        clubSubscriptionId: "s1",
        dueDate: date("2027-01-20"),
      }),
    );
  });

  it("suspensa não gera mensalidade nova", async () => {
    const { payments, sync } = setup({});
    await sync("2027-02-25");
    expect(payments.createForClub).not.toHaveBeenCalled();
  });

  it("paga depois do fim do mês: recomeça no dia do pagamento", async () => {
    const { state, sync, months } = setup({
      status: "PAID",
      paidAt: new Date("2027-02-10T14:00:00Z"),
    });
    await sync("2027-02-10");
    expect(months()).toEqual(["2026-12-20", "2027-02-10"]);
    expect(state.anchorDate).toEqual(date("2027-02-10"));
  });

  it("cancelada não renova e encerra depois do último dia", async () => {
    const { state, sync, months } = setup(paid, {
      cancelledAt: new Date(),
      endDate: date("2027-01-19"),
    });
    await sync("2027-01-19");
    expect(state.endedAt).toBeNull();
    await sync("2027-01-20");
    expect(state.endedAt).not.toBeNull();
    expect(months()).toHaveLength(1);
  });
});
