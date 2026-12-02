import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPANY_ID } from "../../../test/fixtures/authenticated-users";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import { PrismaService } from "../../prisma/prisma.service";
import { CompanyService } from "../company/company.service";
import { PaymentService } from "../payment/payment.service";
import { PlanService } from "../plan/plan.service";
import { RecurringAppointmentService } from "../recurring-appointment/recurring-appointment.service";
import { ClientPlanService } from "./client-plan.service";
import { CreateClientPlanDto } from "./dto/create-client-plan.dto";

const anyDate: unknown = expect.any(Date);

describe("ClientPlanService", () => {
  let clientPlanService: ClientPlanService;
  const prismaMock = {
    // Suporta a transação interativa (com opções) e a lista de operações.
    $transaction: vi.fn(
      (arg: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) =>
        typeof arg === "function" ? arg(prismaMock) : Promise.all(arg),
    ),
    clientPlan: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    // Aulas da semana da agenda "a combinar" (weekUsed).
    appointment: { count: vi.fn(), findFirst: vi.fn() },
  };
  const planServiceMock = { findOne: vi.fn() };
  const companyServiceMock = { getTimeZone: vi.fn() };
  const recurringServiceMock = {
    createForClientPlan: vi.fn(),
    endForClientPlan: vi.fn(),
    endForClientPlanAt: vi.fn(),
  };
  const paymentServiceMock = {
    createForClientPlan: vi.fn(),
    cancelUpcomingForClientPlan: vi.fn(),
  };

  // Como o PlanService devolve: valores Decimal e serviços com isActive.
  const plan = {
    id: "plan-1",
    isActive: true,
    monthlyPrice: new Decimal(400),
    services: [
      {
        id: "service-1",
        name: "Fisioterapia",
        isActive: true,
        sessionsPerWeek: 1,
      },
      { id: "service-2", name: "Pilates", isActive: true, sessionsPerWeek: 1 },
    ],
    periods: [
      {
        months: 3,
        discountPercent: new Decimal(10),
        monthlyDiscountPercent: new Decimal(5),
      },
    ],
  };

  const days = [
    { weekDay: "TUESDAY" as const, startTime: "10:00", endTime: "11:00" },
  ];
  const dto: CreateClientPlanDto = {
    clientId: "client-1",
    planId: "plan-1",
    months: 3,
    billingType: "MONTHLY",
    schedules: [
      { serviceId: "service-1", professionalId: "professional-1", days },
      { serviceId: "service-2", professionalId: "professional-2", days },
    ],
  };

  // Valores repassados ao PaymentService, como texto para comparar.
  const charges = () =>
    (
      paymentServiceMock.createForClientPlan.mock.calls[0][3] as {
        amount: Decimal;
        dueDate: Date | null;
      }[]
    ).map(({ amount, dueDate }) => ({
      amount: amount.toFixed(2),
      dueDate: dueDate?.toISOString().slice(0, 10) ?? null,
    }));

  beforeEach(async () => {
    vi.clearAllMocks();
    // "Hoje" fixo: 2026-10-09 às 12h UTC (9h em São Paulo).
    vi.setSystemTime(new Date("2026-10-09T12:00:00.000Z"));
    planServiceMock.findOne.mockResolvedValue(plan);
    companyServiceMock.getTimeZone.mockResolvedValue("America/Sao_Paulo");
    prismaMock.clientPlan.create.mockResolvedValue({ id: "client-plan-1" });
    prismaMock.clientPlan.findFirst.mockResolvedValue({
      id: "client-plan-1",
      recurringAppointments: [],
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClientPlanService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: PlanService, useValue: planServiceMock },
        { provide: CompanyService, useValue: companyServiceMock },
        {
          provide: RecurringAppointmentService,
          useValue: recurringServiceMock,
        },
        { provide: PaymentService, useValue: paymentServiceMock },
      ],
    }).compile();

    clientPlanService = module.get<ClientPlanService>(ClientPlanService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("create: valores e período", () => {
    it("deve gravar a contratação com os valores congelados do mensal", async () => {
      await clientPlanService.create(dto, COMPANY_ID);

      const { data } = prismaMock.clientPlan.create.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(data).toMatchObject({
        companyId: COMPANY_ID,
        clientId: "client-1",
        planId: "plan-1",
        billingType: "MONTHLY",
        months: 3,
        startDate: new Date("2026-10-09"),
        endDate: new Date("2027-01-08"),
        firstDueDate: null,
      });
      expect(String(data.monthlyAmount)).toBe("400");
      expect(String(data.discountPercent)).toBe("5");
      expect(String(data.totalAmount)).toBe("1140");
    });

    it("mensal: uma parcela por mês, com vencimentos a partir do primeiro", async () => {
      await clientPlanService.create(
        { ...dto, firstDueDate: new Date("2026-10-31") },
        COMPANY_ID,
      );

      expect(paymentServiceMock.createForClientPlan).toHaveBeenCalledWith(
        prismaMock,
        COMPANY_ID,
        "client-plan-1",
        expect.any(Array),
      );
      expect(charges()).toEqual([
        { amount: "380.00", dueDate: "2026-10-31" },
        { amount: "380.00", dueDate: "2026-11-30" },
        { amount: "380.00", dueDate: "2026-12-31" },
      ]);
    });

    it("integral: um único pagamento com o total e o desconto integral", async () => {
      await clientPlanService.create(
        { ...dto, billingType: "INTEGRAL" },
        COMPANY_ID,
      );

      expect(charges()).toEqual([{ amount: "1080.00", dueDate: null }]);
    });

    it("deve aceitar data de início futura", async () => {
      await clientPlanService.create(
        { ...dto, startDate: new Date("2026-10-15") },
        COMPANY_ID,
      );

      expect(prismaMock.clientPlan.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          startDate: new Date("2026-10-15"),
          endDate: new Date("2027-01-14"),
        }) as unknown,
      });
    });

    it("deve considerar 'hoje' no fuso da empresa", async () => {
      // 01:00 UTC de 10/10 ainda é 09/10 em São Paulo.
      vi.setSystemTime(new Date("2026-10-10T01:00:00.000Z"));

      await clientPlanService.create(dto, COMPANY_ID);

      expect(prismaMock.clientPlan.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          startDate: new Date("2026-10-09"),
        }) as unknown,
      });
    });

    it("deve recusar data de início passada sem gravar", async () => {
      await expect(
        clientPlanService.create(
          { ...dto, startDate: new Date("2026-10-08") },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });

  describe("create: agendas", () => {
    it("deve criar uma recorrência por serviço com o período da contratação", async () => {
      await clientPlanService.create(dto, COMPANY_ID);

      expect(recurringServiceMock.createForClientPlan).toHaveBeenCalledTimes(2);
      expect(recurringServiceMock.createForClientPlan).toHaveBeenCalledWith(
        prismaMock,
        {
          serviceId: "service-2",
          professionalId: "professional-2",
          days,
          clientPlanId: "client-plan-1",
          clientId: "client-1",
          startDate: new Date("2026-10-09"),
          endDate: new Date("2027-01-08"),
        },
        COMPANY_ID,
        "America/Sao_Paulo",
      );
    });

    it("deve usar uma transação com tempo limite maior", async () => {
      await clientPlanService.create(dto, COMPANY_ID);

      expect(prismaMock.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000 },
      );
    });

    it("deve propagar o conflito de agenda (a transação desfaz tudo)", async () => {
      recurringServiceMock.createForClientPlan.mockRejectedValueOnce(
        new ConflictException("O cliente já possui um agendamento"),
      );

      await expect(
        clientPlanService.create(dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(paymentServiceMock.createForClientPlan).not.toHaveBeenCalled();
    });

    it.each([
      {
        caso: "falta um serviço",
        schedules: [{ serviceId: "service-1", professionalId: "p", days }],
      },
      {
        caso: "serviço fora do plano",
        schedules: [
          { serviceId: "service-1", professionalId: "p", days },
          { serviceId: "service-2", professionalId: "p", days },
          { serviceId: "service-9", professionalId: "p", days },
        ],
      },
      {
        // Duas agendas do mesmo serviço só valem somando a frequência.
        caso: "serviço repetido além da frequência",
        schedules: [
          { serviceId: "service-1", professionalId: "p", days },
          { serviceId: "service-1", professionalId: "p", days },
          { serviceId: "service-2", professionalId: "p", days },
        ],
      },
    ])(
      "deve recusar agendas que não cobrem o plano ($caso)",
      async ({ schedules }) => {
        await expect(
          clientPlanService.create({ ...dto, schedules }, COMPANY_ID),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(prismaMock.$transaction).not.toHaveBeenCalled();
      },
    );
  });

  describe("create: frequência semanal", () => {
    const twoDays = [
      ...days,
      { weekDay: "THURSDAY" as const, startTime: "10:00", endTime: "11:00" },
    ];
    const twoPerWeek = {
      ...plan,
      services: [plan.services[0], { ...plan.services[1], sessionsPerWeek: 2 }],
    };

    it.each([
      { caso: "a menos", pilates: days },
      { caso: "a mais", pilates: [...twoDays, ...days] },
    ])(
      "deve recusar quantidade de dias diferente da prevista ($caso)",
      async ({ pilates }) => {
        planServiceMock.findOne.mockResolvedValueOnce(twoPerWeek);

        await expect(
          clientPlanService.create(
            {
              ...dto,
              schedules: [
                dto.schedules[0],
                { ...dto.schedules[1], days: pilates },
              ],
            },
            COMPANY_ID,
          ),
        ).rejects.toThrow(
          "Pilates: escolha 2 dias da semana (o plano prevê 2 atendimentos por semana)",
        );
        expect(prismaMock.$transaction).not.toHaveBeenCalled();
      },
    );

    it("deve usar o singular quando o plano prevê um atendimento", async () => {
      await expect(
        clientPlanService.create(
          {
            ...dto,
            schedules: [
              { ...dto.schedules[0], days: twoDays },
              dto.schedules[1],
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toThrow(
        "Fisioterapia: escolha 1 dia da semana (o plano prevê 1 atendimento por semana)",
      );
    });

    it("deve aceitar o serviço dividido em agendas de turmas diferentes, somando os dias", async () => {
      planServiceMock.findOne.mockResolvedValueOnce(twoPerWeek);

      await clientPlanService.create(
        {
          ...dto,
          schedules: [
            dto.schedules[0],
            { ...dto.schedules[1], classGroupId: "turma-segunda", days },
            {
              ...dto.schedules[1],
              classGroupId: "turma-quinta",
              days: [twoDays[1]],
            },
          ],
        },
        COMPANY_ID,
      );

      // Uma recorrência por agenda: Fisioterapia e as duas de Pilates.
      expect(recurringServiceMock.createForClientPlan).toHaveBeenCalledTimes(3);
      expect(recurringServiceMock.createForClientPlan).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({
          serviceId: "service-2",
          classGroupId: "turma-quinta",
          days: [twoDays[1]],
        }),
        COMPANY_ID,
        "America/Sao_Paulo",
      );
    });

    it("deve recusar a mesma turma em duas agendas do serviço", async () => {
      planServiceMock.findOne.mockResolvedValueOnce(twoPerWeek);

      await expect(
        clientPlanService.create(
          {
            ...dto,
            schedules: [
              dto.schedules[0],
              { ...dto.schedules[1], classGroupId: "turma-1", days },
              {
                ...dto.schedules[1],
                classGroupId: "turma-1",
                days: [twoDays[1]],
              },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toThrow("A mesma turma aparece em duas agendas");
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("aceita o serviço a combinar: sem dias, com a cota da frequência do plano", async () => {
      planServiceMock.findOne.mockResolvedValueOnce(twoPerWeek);

      await clientPlanService.create(
        {
          ...dto,
          schedules: [
            dto.schedules[0],
            {
              serviceId: "service-2",
              professionalId: "professional-2",
              days: [],
              flexible: true,
            },
          ],
        },
        COMPANY_ID,
      );

      expect(recurringServiceMock.createForClientPlan).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({ serviceId: "service-2", weeklyQuota: 2 }),
        COMPANY_ID,
        "America/Sao_Paulo",
      );
    });

    it("aceita a agenda mista: um dia fixo e o restante a combinar", async () => {
      planServiceMock.findOne.mockResolvedValueOnce(twoPerWeek);

      await clientPlanService.create(
        {
          ...dto,
          schedules: [
            dto.schedules[0],
            { ...dto.schedules[1], days },
            {
              serviceId: "service-2",
              professionalId: "professional-2",
              days: [],
              flexible: true,
            },
          ],
        },
        COMPANY_ID,
      );

      // 2 por semana, 1 dia fixo: a cota a combinar é de 1 aula.
      expect(recurringServiceMock.createForClientPlan).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({
          serviceId: "service-2",
          flexible: true,
          weeklyQuota: 1,
        }),
        COMPANY_ID,
        "America/Sao_Paulo",
      );
    });

    it.each([
      [
        "com dias",
        [{ ...dto.schedules[1], flexible: true }],
        "A agenda a combinar não tem dias nem turma",
      ],
      [
        "repetida no serviço",
        [
          { ...dto.schedules[1], days: [], flexible: true },
          { ...dto.schedules[1], days: [], flexible: true },
        ],
        "Um serviço tem no máximo uma agenda a combinar",
      ],
      [
        "quando os dias fixos já completam a frequência",
        [
          { ...dto.schedules[1], days: [], flexible: true },
          { ...dto.schedules[1], days: twoDays },
        ],
        "os dias fixos já completam a frequência",
      ],
    ])("recusa a agenda a combinar %s", async (_caso, pilates, message) => {
      planServiceMock.findOne.mockResolvedValueOnce(twoPerWeek);

      await expect(
        clientPlanService.create(
          { ...dto, schedules: [dto.schedules[0], ...pilates] },
          COMPANY_ID,
        ),
      ).rejects.toThrow(message);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("deve aceitar a quantidade exata de dias", async () => {
      planServiceMock.findOne.mockResolvedValueOnce(twoPerWeek);

      await expect(
        clientPlanService.create(
          {
            ...dto,
            schedules: [
              dto.schedules[0],
              { ...dto.schedules[1], days: twoDays },
            ],
          },
          COMPANY_ID,
        ),
      ).resolves.toBeDefined();
    });
  });

  describe("create: plano", () => {
    it("deve recusar plano inativo", async () => {
      planServiceMock.findOne.mockResolvedValueOnce({
        ...plan,
        isActive: false,
      });

      await expect(
        clientPlanService.create(dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("deve recusar plano com serviço inativo", async () => {
      planServiceMock.findOne.mockResolvedValueOnce({
        ...plan,
        services: [plan.services[0], { ...plan.services[1], isActive: false }],
      });

      await expect(
        clientPlanService.create(dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("deve recusar período que o plano não tem (inclusive plano sem períodos)", async () => {
      await expect(
        clientPlanService.create({ ...dto, months: 6 }, COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);

      planServiceMock.findOne.mockResolvedValueOnce({ ...plan, periods: [] });
      await expect(
        clientPlanService.create(dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("deve propagar o 404 de plano de outra empresa", async () => {
      planServiceMock.findOne.mockRejectedValueOnce(new NotFoundException());

      await expect(
        clientPlanService.create(dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("changePlan (troca de plano)", () => {
    // Contratação mensal ativa de 01/10/2026 a 31/12/2026; "hoje" é 09/10/2026.
    const current = {
      id: "old-plan",
      clientId: "client-1",
      billingType: "MONTHLY",
      startDate: new Date("2026-10-01"),
      endDate: new Date("2026-12-31"),
      cancelledAt: null,
      replacedById: null,
      recurringAppointments: [],
    };
    const change = {
      planId: "plan-1",
      months: 3,
      billingType: "MONTHLY" as const,
      startDate: new Date("2026-10-15"),
      firstDueDate: new Date("2026-10-15"),
      schedules: dto.schedules,
    };

    beforeEach(() => {
      planServiceMock.findOne.mockResolvedValue(plan);
      prismaMock.clientPlan.findFirst.mockResolvedValue(current);
      prismaMock.clientPlan.updateMany.mockResolvedValue({ count: 1 });
      prismaMock.clientPlan.create.mockResolvedValue({ id: "new-plan" });
    });

    it("encerra a atual na véspera, cria a nova na data da troca e liga as duas", async () => {
      await clientPlanService.changePlan("old-plan", change, COMPANY_ID);

      // A antiga termina em 14/10 (só se ninguém trocou ou cancelou antes).
      expect(prismaMock.clientPlan.updateMany).toHaveBeenCalledWith({
        where: {
          id: "old-plan",
          companyId: COMPANY_ID,
          cancelledAt: null,
          replacedById: null,
        },
        data: { endDate: new Date("2026-10-14"), updatedAt: anyDate },
      });
      // Agendas até 14/10; aulas canceladas a partir de 15/10 00:00 (São Paulo).
      expect(recurringServiceMock.endForClientPlanAt).toHaveBeenCalledWith(
        prismaMock,
        "old-plan",
        new Date("2026-10-14"),
        new Date("2026-10-15T03:00:00.000Z"),
        COMPANY_ID,
      );
      expect(
        paymentServiceMock.cancelUpcomingForClientPlan,
      ).toHaveBeenCalledWith(prismaMock, "old-plan", new Date("2026-10-15"));
      // A nova é do mesmo cliente e começa na data da troca.
      expect(prismaMock.clientPlan.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          clientId: "client-1",
          startDate: new Date("2026-10-15"),
        }) as unknown,
      });
      expect(prismaMock.clientPlan.update).toHaveBeenCalledWith({
        where: { id: "old-plan" },
        data: { replacedById: "new-plan" },
      });
    });

    it("integral: não mexe nas parcelas da atual", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValue({
        ...current,
        billingType: "INTEGRAL",
      });

      await clientPlanService.changePlan("old-plan", change, COMPANY_ID);

      expect(
        paymentServiceMock.cancelUpcomingForClientPlan,
      ).not.toHaveBeenCalled();
    });

    it("recusa quando outra troca ou cancelamento chegou antes, sem criar a nova", async () => {
      prismaMock.clientPlan.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        clientPlanService.changePlan("old-plan", change, COMPANY_ID),
      ).rejects.toThrow("já foi trocada ou cancelada");
      expect(prismaMock.clientPlan.create).not.toHaveBeenCalled();
    });

    it.each([
      ["cancelada", { cancelledAt: new Date() }, change, "está cancelada"],
      ["já trocada", { replacedById: "x" }, change, "já foi trocada"],
      [
        "troca no dia do início",
        {},
        { ...change, startDate: new Date("2026-10-01") },
        "depois do início",
      ],
      [
        "troca depois do fim",
        {},
        { ...change, startDate: new Date("2027-01-05") },
        "dentro do período",
      ],
    ])("recusa: %s", async (_caso, patch, input, message) => {
      prismaMock.clientPlan.findFirst.mockResolvedValue({
        ...current,
        ...patch,
      });

      await expect(
        clientPlanService.changePlan("old-plan", input, COMPANY_ID),
      ).rejects.toThrow(message);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });
  });

  describe("cancel", () => {
    // Contrato mensal ativo de 09/10/2026 a 08/01/2027; "hoje" é 09/10/2026.
    const active = {
      id: "client-plan-1",
      billingType: "MONTHLY",
      endDate: new Date("2027-01-08"),
      cancelledAt: null,
      recurringAppointments: [],
    };

    beforeEach(() => {
      prismaMock.clientPlan.findFirst.mockResolvedValue(active);
      prismaMock.clientPlan.updateMany.mockResolvedValue({ count: 1 });
    });

    it("deve recusar e não encerrar nada quando outro cancelamento chegou antes", async () => {
      // As duas requisições leram cancelledAt = null; a segunda não altera linha.
      prismaMock.clientPlan.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        clientPlanService.cancel("client-plan-1", COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(recurringServiceMock.endForClientPlan).not.toHaveBeenCalled();
      expect(
        paymentServiceMock.cancelUpcomingForClientPlan,
      ).not.toHaveBeenCalled();
    });

    it("mensal: registra o cancelamento, encerra as agendas e cancela as parcelas a vencer", async () => {
      await clientPlanService.cancel("client-plan-1", COMPANY_ID);

      // Só cancela se ainda não estiver cancelada, e só na empresa do usuário.
      expect(prismaMock.clientPlan.updateMany).toHaveBeenCalledWith({
        where: {
          id: "client-plan-1",
          companyId: COMPANY_ID,
          cancelledAt: null,
        },
        data: { cancelledAt: anyDate, updatedAt: anyDate },
      });
      expect(recurringServiceMock.endForClientPlan).toHaveBeenCalledWith(
        prismaMock,
        "client-plan-1",
        COMPANY_ID,
      );
      // A partir de hoje no fuso da empresa: as atrasadas ficam PENDING.
      expect(
        paymentServiceMock.cancelUpcomingForClientPlan,
      ).toHaveBeenCalledWith(
        prismaMock,
        "client-plan-1",
        new Date("2026-10-09"),
      );
    });

    it("integral: encerra as agendas sem mexer no pagamento", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValue({
        ...active,
        billingType: "INTEGRAL",
      });

      await clientPlanService.cancel("client-plan-1", COMPANY_ID);

      expect(recurringServiceMock.endForClientPlan).toHaveBeenCalled();
      expect(
        paymentServiceMock.cancelUpcomingForClientPlan,
      ).not.toHaveBeenCalled();
    });

    it("deve recusar cancelar de novo", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValue({
        ...active,
        cancelledAt: new Date("2026-10-08T15:00:00.000Z"),
      });

      await expect(
        clientPlanService.cancel("client-plan-1", COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("deve recusar contratação cujo período já terminou", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValue({
        ...active,
        endDate: new Date("2026-10-08"),
      });

      await expect(
        clientPlanService.cancel("client-plan-1", COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("deve aceitar cancelar no último dia do período", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValue({
        ...active,
        endDate: new Date("2026-10-09"),
      });

      await expect(
        clientPlanService.cancel("client-plan-1", COMPANY_ID),
      ).resolves.toBeDefined();
    });

    it("deve lançar NotFoundException para contratação de outra empresa", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValueOnce(null);

      await expect(
        clientPlanService.cancel("client-plan-1", COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("consultas", () => {
    it("deve filtrar por empresa, cliente e plano", async () => {
      prismaMock.clientPlan.findMany.mockResolvedValue([]);
      prismaMock.clientPlan.count.mockResolvedValue(0);

      await clientPlanService.findAll(
        { page: 1, limit: 10, clientId: "client-1", planId: "plan-1" },
        COMPANY_ID,
      );

      expect(prismaMock.clientPlan.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            companyId: COMPANY_ID,
            clientId: "client-1",
            planId: "plan-1",
          },
        }),
      );
    });

    it("deve devolver o cliente, o plano e as agendas com serviço, profissional e dias em HH:MM", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValueOnce({
        id: "client-plan-1",
        startDate: new Date("2026-11-11T00:00:00.000Z"),
        endDate: new Date("2027-05-10T00:00:00.000Z"),
        client: { id: "c1", name: "Ana", photoUrl: null },
        plan: { id: "p1", name: "Pacote" },
        recurringAppointments: [
          {
            id: "r1",
            serviceId: "s1",
            professionalId: "pr1",
            isActive: true,
            weeklyQuota: null,
            service: { id: "s1", name: "Corte", color: "#fff", duration: 30 },
            professional: { id: "pr1", name: "Bia", photoUrl: null },
            days: [
              {
                weekDay: 1,
                startTime: new Date("1970-01-01T09:00:00.000Z"),
                endTime: new Date("1970-01-01T09:30:00.000Z"),
              },
            ],
          },
        ],
      });

      const result = await clientPlanService.findOne(
        "client-plan-1",
        COMPANY_ID,
      );

      expect(result.client.name).toBe("Ana");
      expect(result.plan.name).toBe("Pacote");
      expect(result.recurringAppointments[0].days).toEqual([
        { weekDay: 1, startTime: "09:00", endTime: "09:30" },
      ]);
      expect(result.recurringAppointments[0].service.name).toBe("Corte");
      // Dias fixos: sem cota da semana.
      expect(result.recurringAppointments[0].weekUsed).toBeNull();
    });

    it("na agenda a combinar, conta as aulas da semana atual que valem na cota", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValueOnce({
        id: "client-plan-1",
        startDate: new Date("2026-11-11T00:00:00.000Z"),
        endDate: new Date("2027-05-10T00:00:00.000Z"),
        client: { id: "c1", name: "Ana", photoUrl: null },
        plan: { id: "p1", name: "Pacote" },
        recurringAppointments: [
          {
            id: "r1",
            serviceId: "s1",
            professionalId: "pr1",
            isActive: true,
            weeklyQuota: 2,
            startDate: new Date("2026-11-11T00:00:00.000Z"),
            endDate: new Date("2027-05-10T00:00:00.000Z"),
            service: { id: "s1", name: "Pilates", color: null, duration: 60 },
            professional: { id: "pr1", name: "Bia", photoUrl: null },
            days: [],
          },
        ],
      });
      prismaMock.appointment.count.mockResolvedValueOnce(1);

      const result = await clientPlanService.findOne(
        "client-plan-1",
        COMPANY_ID,
      );

      expect(result.recurringAppointments[0].weekUsed).toBe(1);
      // Semana de "hoje" (09/10/2026, sexta) no fuso da empresa; canceladas fora.
      expect(prismaMock.appointment.count).toHaveBeenCalledWith({
        where: {
          recurringAppointment: {
            clientPlanId: "client-plan-1",
            serviceId: "s1",
            weeklyQuota: { not: null },
          },
          status: { not: "CANCELLED" },
          startAt: {
            gte: new Date("2026-10-05T03:00:00.000Z"),
            lt: new Date("2026-10-12T03:00:00.000Z"),
          },
        },
      });
    });

    it("devolve o andamento: sessões previstas (fixas + a combinar), realizadas, faltas e a próxima", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValueOnce({
        id: "client-plan-1",
        startDate: new Date("2026-11-11T00:00:00.000Z"),
        endDate: new Date("2027-05-10T00:00:00.000Z"),
        client: { id: "c1", name: "Ana", photoUrl: null },
        plan: { id: "p1", name: "Pacote" },
        recurringAppointments: [
          {
            id: "r1",
            serviceId: "s1",
            professionalId: "pr1",
            isActive: true,
            weeklyQuota: 2,
            startDate: new Date("2026-11-11T00:00:00.000Z"),
            endDate: new Date("2027-05-10T00:00:00.000Z"),
            service: { id: "s1", name: "Pilates", color: null, duration: 60 },
            professional: { id: "pr1", name: "Bia", photoUrl: null },
            days: [],
          },
          {
            id: "r2",
            serviceId: "s2",
            professionalId: "pr1",
            isActive: true,
            weeklyQuota: null,
            service: { id: "s2", name: "Massagem", color: null, duration: 60 },
            professional: { id: "pr1", name: "Bia", photoUrl: null },
            days: [],
          },
        ],
      });
      const next = new Date("2026-10-10T12:00:00.000Z");
      prismaMock.appointment.count
        .mockResolvedValueOnce(1) // semana da agenda a combinar
        .mockResolvedValueOnce(26) // sessões fixas não canceladas
        .mockResolvedValueOnce(10) // realizadas
        .mockResolvedValueOnce(2); // faltas
      prismaMock.appointment.findFirst.mockResolvedValueOnce({ startAt: next });

      const result = await clientPlanService.findOne(
        "client-plan-1",
        COMPANY_ID,
      );

      // 26 fixas + 52 previstas (2 por semana de 11/11/2026 a 10/05/2027).
      expect(result.progress).toEqual({
        total: 78,
        completed: 10,
        noShows: 2,
        nextAt: next,
      });
    });

    it("deve ordenar pelo cliente A→Z, a mais recente primeiro, e não buscar o fuso sem filtro", async () => {
      prismaMock.clientPlan.findMany.mockResolvedValue([]);
      prismaMock.clientPlan.count.mockResolvedValue(0);

      await clientPlanService.findAll({ page: 1, limit: 10 }, COMPANY_ID);

      expect(prismaMock.clientPlan.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [
            { client: { normalizedName: "asc" } },
            { startDate: "desc" },
            { id: "asc" },
          ],
        }),
      );
      expect(companyServiceMock.getTimeZone).not.toHaveBeenCalled();
    });

    it.each([
      [
        "active",
        { cancelledAt: null, endDate: { gte: new Date("2026-10-09") } },
      ],
      ["ended", { cancelledAt: null, endDate: { lt: new Date("2026-10-09") } }],
      ["cancelled", { cancelledAt: { not: null } }],
    ] as const)(
      "deve filtrar por status %s com 'hoje' no fuso da empresa",
      async (status, expected) => {
        prismaMock.clientPlan.findMany.mockResolvedValue([]);
        prismaMock.clientPlan.count.mockResolvedValue(0);

        await clientPlanService.findAll(
          { page: 1, limit: 10, status },
          COMPANY_ID,
        );

        expect(prismaMock.clientPlan.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { companyId: COMPANY_ID, ...expected },
          }),
        );
      },
    );

    it("deve lançar NotFoundException para contratação de outra empresa", async () => {
      prismaMock.clientPlan.findFirst.mockResolvedValueOnce(null);

      await expect(
        clientPlanService.findOne("client-plan-1", COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
