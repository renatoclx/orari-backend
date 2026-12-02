import { EventEmitter2 } from "@nestjs/event-emitter";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPANY_ID } from "../../../test/fixtures/authenticated-users";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { AppointmentService } from "../appointment/appointment.service";
import { CompanyService } from "../company/company.service";
import { ClassSessionService } from "../class-group/class-session.service";
import { PaymentService } from "../payment/payment.service";
import { PeopleService } from "../people/people.service";
import { ServiceService } from "../service/service.service";
import { CreateRecurringAppointmentDto } from "./dto/create-recurring-appointment.dto";
import { RecurringAppointmentService } from "./recurring-appointment.service";

const anyDate: unknown = expect.any(Date);

// Os anúncios dos agendamentos (mensagens automáticas) são só registrados.
const eventsMock = { emit: vi.fn() };

describe("RecurringAppointmentService", () => {
  let recurringService: RecurringAppointmentService;
  const prismaMock = {
    // Suporta as duas formas: lista de operações e transação interativa.
    $transaction: vi.fn(
      (arg: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) =>
        typeof arg === "function" ? arg(prismaMock) : Promise.all(arg),
    ),
    appointment: { aggregate: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    classGroup: { findFirst: vi.fn() },
    clientPlan: { findFirst: vi.fn() },
    recurringAppointment: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const peopleServiceMock = { findOne: vi.fn() };
  const serviceServiceMock = { findActive: vi.fn() };
  const appointmentServiceMock = {
    findOne: vi.fn(),
    // Trava da agenda (pg_advisory_xact_lock); no teste, só registra a chamada.
    lockAgenda: vi.fn(),
    rescheduleFromRecurrence: vi.fn(),
    cancelFromRecurrence: vi.fn(),
    createFromRecurrence: vi.fn(),
    cancelFutureFromRecurrence: vi.fn(),
    cancelFutureFromClassGroup: vi.fn(),
  };
  const paymentServiceMock = {
    createPendingForAppointments: vi.fn(),
    cancelPendingForRecurrence: vi.fn(),
    moveDueDate: vi.fn(),
    cancelPendingForAppointment: vi.fn(),
    settlePendingForRecurrence: vi.fn(),
  };
  const classSessionServiceMock = {
    ensureRecurrenceFitsClassGroup: vi.fn(),
    reserveForOccurrences: vi.fn(),
    resolveClassGroupSlot: vi.fn(),
    reserveSeat: vi.fn(),
  };
  // Os testes de geração usam UTC para facilitar a leitura das datas.
  const companyServiceMock = { getTimeZone: vi.fn().mockResolvedValue("UTC") };

  // Horários gerados na chamada mais recente ao AppointmentService.
  const generatedOccurrences = () =>
    (
      appointmentServiceMock.createFromRecurrence.mock.calls.at(-1)?.[2] as
        { startAt: Date; endAt: Date }[] | undefined
    )?.map((occurrence) => occurrence.startAt.toISOString()) ?? [];

  // Período de dois meses (não há mais limite de duração).
  const endDate = new Date("2026-11-30");

  const dto: CreateRecurringAppointmentDto = {
    clientId: "client-1",
    professionalId: "professional-1",
    serviceId: "service-1",
    startDate: new Date("2026-10-01"),
    endDate,
    days: [{ weekDay: "TUESDAY", startTime: "14:00", endTime: "15:00" }],
  };

  // Como o banco devolve: horários são Date na data de referência 1970-01-01.
  const stored = {
    id: "recurring-1",
    companyId: COMPANY_ID,
    clientId: "client-1",
    professionalId: "professional-1",
    serviceId: "service-1",
    startDate: dto.startDate,
    endDate,
    note: null,
    isActive: true,
    clientPlanId: null,
    createdAt: new Date("2026-09-17"),
    updatedAt: null,
    client: { id: "client-1", name: "Ana Paula", photoUrl: null },
    professional: { id: "professional-1", name: "Carla", photoUrl: null },
    service: {
      id: "service-1",
      name: "Pilates",
      color: "#FF8800",
      duration: 60,
    },
    days: [
      {
        id: "day-1",
        recurringAppointmentId: "recurring-1",
        weekDay: "TUESDAY",
        startTime: new Date("1970-01-01T14:00:00.000Z"),
        endTime: new Date("1970-01-01T15:00:00.000Z"),
        createdAt: new Date("2026-09-17"),
        updatedAt: null,
      },
    ],
  };

  // Como o AppointmentService devolve os agendamentos criados.
  const createdAppointments = [
    { id: "appointment-1", startAt: new Date("2026-10-06T14:00:00.000Z") },
  ];

  beforeEach(async () => {
    vi.clearAllMocks();
    peopleServiceMock.findOne.mockImplementation((id: string) =>
      id === "client-1" ? { id, type: "CLIENT" } : { id, type: "PROFESSIONAL" },
    );
    serviceServiceMock.findActive.mockResolvedValue({
      duration: 60,
      price: 100,
    });
    appointmentServiceMock.createFromRecurrence.mockResolvedValue(
      createdAppointments,
    );
    // Relógio fixo: as ocorrências geradas dependem de "hoje".
    vi.setSystemTime(new Date("2026-09-30T12:00:00.000Z"));
    prismaMock.recurringAppointment.create.mockResolvedValue(stored);
    prismaMock.recurringAppointment.update.mockResolvedValue(stored);
    prismaMock.recurringAppointment.findFirst.mockResolvedValue(stored);
    companyServiceMock.getTimeZone.mockResolvedValue("UTC");

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RecurringAppointmentService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: PeopleService, useValue: peopleServiceMock },
        { provide: ServiceService, useValue: serviceServiceMock },
        { provide: AppointmentService, useValue: appointmentServiceMock },
        { provide: CompanyService, useValue: companyServiceMock },
        { provide: PaymentService, useValue: paymentServiceMock },
        { provide: ClassSessionService, useValue: classSessionServiceMock },
        { provide: EventEmitter2, useValue: eventsMock },
      ],
    }).compile();

    recurringService = module.get<RecurringAppointmentService>(
      RecurringAppointmentService,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("geração de agendamentos", () => {
    it("deve gerar uma ocorrência por dia da semana até a data final", async () => {
      await recurringService.create(dto, COMPANY_ID);

      const occurrences = generatedOccurrences();
      // Terças a partir de 2026-10-06 (a de 2026-09-30 é quarta), até 2026-11-30.
      expect(occurrences[0]).toBe("2026-10-06T14:00:00.000Z");
      expect(occurrences[1]).toBe("2026-10-13T14:00:00.000Z");
      expect(occurrences.at(-1)).toBe("2026-11-24T14:00:00.000Z");
      expect(occurrences).toHaveLength(8);
    });

    it("deve gerar até a data final informada", async () => {
      const shortEnd = new Date("2026-10-20");

      await recurringService.create({ ...dto, endDate: shortEnd }, COMPANY_ID);

      expect(generatedOccurrences()).toEqual([
        "2026-10-06T14:00:00.000Z",
        "2026-10-13T14:00:00.000Z",
        "2026-10-20T14:00:00.000Z",
      ]);
    });

    it("não deve gerar ocorrências no passado", async () => {
      // Terças de setembro já passaram em 2026-09-30: a primeira gerada é 2026-10-06.
      await recurringService.create(
        {
          ...dto,
          startDate: new Date("2026-09-01"),
          endDate: new Date("2026-10-20"),
        },
        COMPANY_ID,
      );

      const occurrences = generatedOccurrences();
      expect(occurrences[0]).toBe("2026-10-06T14:00:00.000Z");
    });

    it("deve calcular o fim pela duração do serviço", async () => {
      await recurringService.create(dto, COMPANY_ID);

      const [{ startAt, endAt }] = appointmentServiceMock.createFromRecurrence
        .mock.calls[0][2] as { startAt: Date; endAt: Date }[];
      expect(endAt.getTime() - startAt.getTime()).toBe(60 * 60_000);
    });

    it("deve recusar dia que reserva menos tempo que a duração do serviço", async () => {
      await expect(
        recurringService.create(
          {
            ...dto,
            days: [
              { weekDay: "TUESDAY", startTime: "14:00", endTime: "14:30" },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe("fuso da empresa", () => {
    it("deve incluir o último dia quando a data final cai no fuso local", async () => {
      // endDate é data pura: em UTC-3 não pode ser deslocada para o dia anterior.
      companyServiceMock.getTimeZone.mockResolvedValue("America/Sao_Paulo");
      const endDate = new Date("2026-10-20");
      prismaMock.recurringAppointment.create.mockResolvedValueOnce({
        ...stored,
        endDate,
      });

      await recurringService.create({ ...dto, endDate }, COMPANY_ID);

      // 2026-10-20 é uma terça: precisa ser a última ocorrência gerada.
      expect(generatedOccurrences().at(-1)).toBe("2026-10-20T17:00:00.000Z");
    });

    it("não deve gerar ocorrência antes da data de início quando já é noite no fuso da empresa", async () => {
      // 22:00 de quarta (21/10) em São Paulo já é 01:00Z de quinta (22/10): a data
      // pura de início (22/10 à meia-noite UTC) não pode ser lida como "já começou".
      vi.setSystemTime(new Date("2026-10-22T01:00:00.000Z"));
      companyServiceMock.getTimeZone.mockResolvedValue("America/Sao_Paulo");
      const startDate = new Date("2026-10-22");
      const endDate = new Date("2026-10-29");
      prismaMock.recurringAppointment.create.mockResolvedValueOnce({
        ...stored,
        startDate,
        endDate,
      });

      await recurringService.create(
        {
          ...dto,
          startDate,
          endDate,
          days: [
            { weekDay: "WEDNESDAY", startTime: "22:30", endTime: "23:30" },
            { weekDay: "THURSDAY", startTime: "10:00", endTime: "11:00" },
          ],
        },
        COMPANY_ID,
      );

      // Quarta 21/10 às 22:30 local (01:30Z) ainda está no futuro, mas é anterior
      // ao início e não entra. A primeira é a quinta 22/10 às 10:00 local.
      expect(generatedOccurrences()).toEqual([
        "2026-10-22T13:00:00.000Z",
        "2026-10-29T01:30:00.000Z",
        "2026-10-29T13:00:00.000Z",
      ]);
    });

    it("deve começar hoje, e não na data de início, quando ela já passou", async () => {
      // Início em 01/10 (passado): gera a partir de hoje (30/09 12:00Z, em UTC).
      const startDate = new Date("2026-09-01");
      const endDate = new Date("2026-10-07");
      prismaMock.recurringAppointment.create.mockResolvedValueOnce({
        ...stored,
        startDate,
        endDate,
      });

      await recurringService.create({ ...dto, startDate, endDate }, COMPANY_ID);

      expect(generatedOccurrences()[0]).toBe("2026-10-06T14:00:00.000Z");
    });

    it("deve gerar os horários no relógio da empresa", async () => {
      // 14:00 em São Paulo (UTC-3) equivale a 17:00 UTC.
      companyServiceMock.getTimeZone.mockResolvedValue("America/Sao_Paulo");

      await recurringService.create(dto, COMPANY_ID);

      expect(generatedOccurrences()[0]).toBe("2026-10-06T17:00:00.000Z");
    });
  });

  describe("dados relacionados nas respostas", () => {
    // O que a tela precisa, e nada além disso (sem documento nem contatos).
    const expectedInclude = {
      days: { orderBy: { startTime: "asc" } },
      client: { select: { id: true, name: true, photoUrl: true } },
      professional: { select: { id: true, name: true, photoUrl: true } },
      service: {
        select: { id: true, name: true, color: true, duration: true },
      },
      classGroup: { select: { id: true, name: true } },
    };

    it("deve devolver cliente, profissional e serviço junto com os ids planos", async () => {
      const result = await recurringService.create(dto, COMPANY_ID);

      expect(result).toMatchObject({
        clientId: "client-1",
        professionalId: "professional-1",
        serviceId: "service-1",
        clientPlanId: null,
        client: { id: "client-1", name: "Ana Paula", photoUrl: null },
        professional: { id: "professional-1", name: "Carla", photoUrl: null },
        service: {
          id: "service-1",
          name: "Pilates",
          color: "#FF8800",
          duration: 60,
        },
      });
    });

    it("deve ordenar a listagem por início e desempatar pelo id (paginação estável)", async () => {
      prismaMock.recurringAppointment.findMany.mockResolvedValue([stored]);
      prismaMock.recurringAppointment.count.mockResolvedValue(1);

      await recurringService.findAll({ page: 1, limit: 10 }, COMPANY_ID);

      expect(prismaMock.recurringAppointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ startDate: "asc" }, { id: "asc" }],
        }),
      );
    });

    it("deve ordenar pela coluna pedida: cliente A→Z e, no mesmo cliente, pelo início", async () => {
      prismaMock.recurringAppointment.findMany.mockResolvedValue([]);
      prismaMock.recurringAppointment.count.mockResolvedValue(0);

      await recurringService.findAll(
        { page: 1, limit: 10, sortBy: "client", sortDir: "desc" },
        COMPANY_ID,
      );

      expect(prismaMock.recurringAppointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [
            { client: { normalizedName: "desc" } },
            { startDate: "asc" },
            { id: "desc" },
          ],
        }),
      );
    });

    it("deve ordenar o status com as ativas primeiro no sentido crescente", async () => {
      prismaMock.recurringAppointment.findMany.mockResolvedValue([]);
      prismaMock.recurringAppointment.count.mockResolvedValue(0);

      await recurringService.findAll(
        { page: 1, limit: 10, sortBy: "status" },
        COMPANY_ID,
      );

      expect(prismaMock.recurringAppointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [
            { isActive: "desc" },
            { client: { normalizedName: "asc" } },
            { id: "asc" },
          ],
        }),
      );
    });

    it("deve pedir as relações no create, no detalhe, na listagem e na edição", async () => {
      prismaMock.recurringAppointment.findMany.mockResolvedValue([stored]);
      prismaMock.recurringAppointment.count.mockResolvedValue(1);

      await recurringService.create(dto, COMPANY_ID);
      await recurringService.findOne("recurring-1", COMPANY_ID);
      await recurringService.findAll({ page: 1, limit: 10 }, COMPANY_ID);
      await recurringService.update(
        "recurring-1",
        { note: "ajuste" },
        COMPANY_ID,
      );

      for (const call of [
        prismaMock.recurringAppointment.create,
        prismaMock.recurringAppointment.findFirst,
        prismaMock.recurringAppointment.findMany,
        prismaMock.recurringAppointment.update,
      ]) {
        expect(call).toHaveBeenCalledWith(
          expect.objectContaining({ include: expectedInclude }),
        );
      }
    });

    it("deve informar o clientPlanId quando a recorrência é de um pacote", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue({
        ...stored,
        clientPlanId: "client-plan-1",
      });

      await expect(
        recurringService.findOne("recurring-1", COMPANY_ID),
      ).resolves.toMatchObject({ clientPlanId: "client-plan-1" });
    });
  });

  describe("mensagem de conflito com a data", () => {
    it("deve repassar o fuso da empresa para a mensagem de conflito da criação", async () => {
      companyServiceMock.getTimeZone.mockResolvedValue("America/Sao_Paulo");

      await recurringService.create(dto, COMPANY_ID);

      // (tx, dados, ocorrências, fuso, observação)
      expect(appointmentServiceMock.createFromRecurrence).toHaveBeenCalledWith(
        prismaMock,
        expect.anything(),
        expect.any(Array),
        "America/Sao_Paulo",
        null,
      );
    });

    it("deve manter o erro de conflito do AppointmentService sem alterá-lo", async () => {
      appointmentServiceMock.createFromRecurrence.mockRejectedValueOnce(
        new ConflictException(
          "Conflito em 06/10/2026 às 11:00: O profissional já possui um agendamento neste horário",
        ),
      );

      await expect(recurringService.create(dto, COMPANY_ID)).rejects.toThrow(
        "Conflito em 06/10/2026 às 11:00:",
      );
      expect(
        paymentServiceMock.createPendingForAppointments,
      ).not.toHaveBeenCalled();
    });
  });

  describe("pagamentos", () => {
    it("deve gerar um pagamento PENDING por agendamento, com o preço do serviço", async () => {
      await recurringService.create(dto, COMPANY_ID);

      expect(
        paymentServiceMock.createPendingForAppointments,
      ).toHaveBeenCalledWith(
        prismaMock,
        COMPANY_ID,
        createdAppointments,
        100,
        "UTC",
      );
    });

    it("deve recusar serviço sem preço sem gravar nada", async () => {
      serviceServiceMock.findActive.mockResolvedValueOnce({
        duration: 60,
        price: null,
      });

      await expect(
        recurringService.create(dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.recurringAppointment.create).not.toHaveBeenCalled();
    });

    it("deve dar baixa em lote nos pendentes da recorrência", async () => {
      paymentServiceMock.settlePendingForRecurrence.mockResolvedValue(8);
      const settle = { paymentMethodId: "method-1" };

      const result = await recurringService.settlePayments(
        "recurring-1",
        settle,
        COMPANY_ID,
      );

      expect(result).toEqual({ settled: 8 });
      expect(
        paymentServiceMock.settlePendingForRecurrence,
      ).toHaveBeenCalledWith("recurring-1", settle, COMPANY_ID);
    });

    it("deve recusar baixa em lote de recorrência de outra empresa", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce(null);

      await expect(
        recurringService.settlePayments(
          "recurring-1",
          { paymentMethodId: "method-1" },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(
        paymentServiceMock.settlePendingForRecurrence,
      ).not.toHaveBeenCalled();
    });
  });

  describe("cancelamento", () => {
    it("deve cancelar os agendamentos futuros e depois os pagamentos pendentes", async () => {
      await recurringService.update(
        "recurring-1",
        { isActive: false },
        COMPANY_ID,
      );

      const cancelAppointments =
        appointmentServiceMock.cancelFutureFromRecurrence;
      const cancelPayments = paymentServiceMock.cancelPendingForRecurrence;
      expect(cancelAppointments).toHaveBeenCalledWith(
        prismaMock,
        "recurring-1",
        anyDate,
      );
      expect(cancelPayments).toHaveBeenCalledWith(
        prismaMock,
        "recurring-1",
        anyDate,
      );
      // Os pagamentos procuram os agendamentos já cancelados.
      expect(cancelAppointments.mock.invocationCallOrder[0]).toBeLessThan(
        cancelPayments.mock.invocationCallOrder[0],
      );
    });

    it("não deve repetir o cancelamento de uma recorrência já cancelada", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce({
        ...stored,
        isActive: false,
      });

      await recurringService.update(
        "recurring-1",
        { isActive: false },
        COMPANY_ID,
      );

      expect(
        appointmentServiceMock.cancelFutureFromRecurrence,
      ).not.toHaveBeenCalled();
      expect(
        paymentServiceMock.cancelPendingForRecurrence,
      ).not.toHaveBeenCalled();
    });

    it("não deve mexer na agenda quando só a observação muda", async () => {
      await recurringService.update(
        "recurring-1",
        { note: "cliente pediu para manter" },
        COMPANY_ID,
      );

      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { note: "cliente pediu para manter", updatedAt: anyDate },
        }),
      );
      expect(
        appointmentServiceMock.cancelFutureFromRecurrence,
      ).not.toHaveBeenCalled();
      expect(
        paymentServiceMock.cancelPendingForRecurrence,
      ).not.toHaveBeenCalled();
    });
  });

  describe("create", () => {
    it("deve gravar os dias convertendo os horários e devolvê-los em HH:MM", async () => {
      const result = await recurringService.create(dto, COMPANY_ID);

      expect(prismaMock.recurringAppointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            companyId: COMPANY_ID,
            days: {
              create: [
                {
                  weekDay: "TUESDAY",
                  startTime: new Date("1970-01-01T14:00:00.000Z"),
                  endTime: new Date("1970-01-01T15:00:00.000Z"),
                },
              ],
            },
          }) as unknown,
        }),
      );
      expect(result.days).toEqual([
        { weekDay: "TUESDAY", startTime: "14:00", endTime: "15:00" },
      ]);
    });

    it("deve recusar dia com fim anterior ao início", async () => {
      await expect(
        recurringService.create(
          {
            ...dto,
            days: [
              { weekDay: "TUESDAY", startTime: "15:00", endTime: "14:00" },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("deve recusar horários sobrepostos no mesmo dia da semana", async () => {
      await expect(
        recurringService.create(
          {
            ...dto,
            days: [
              { weekDay: "TUESDAY", startTime: "14:00", endTime: "15:00" },
              { weekDay: "TUESDAY", startTime: "14:30", endTime: "16:00" },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("deve aceitar horários encostados no mesmo dia e dias diferentes", async () => {
      await expect(
        recurringService.create(
          {
            ...dto,
            days: [
              { weekDay: "TUESDAY", startTime: "14:00", endTime: "15:00" },
              { weekDay: "TUESDAY", startTime: "15:00", endTime: "16:00" },
              { weekDay: "FRIDAY", startTime: "14:30", endTime: "15:30" },
            ],
          },
          COMPANY_ID,
        ),
      ).resolves.toBeDefined();
    });

    it("deve recusar endDate anterior a startDate", async () => {
      await expect(
        recurringService.create(
          { ...dto, endDate: new Date("2026-09-01") },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("deve aceitar período de um ano: não há mais limite de 60 dias", async () => {
      // 2026-10-01 a 2027-09-30, toda terça.
      await expect(
        recurringService.create(
          { ...dto, endDate: new Date("2027-09-30") },
          COMPANY_ID,
        ),
      ).resolves.toBeDefined();
      expect(generatedOccurrences()).toHaveLength(52);
      expect(generatedOccurrences().at(-1)).toBe("2027-09-28T14:00:00.000Z");
    });

    it("deve usar o tempo maior de transação, por gerar muitos agendamentos", async () => {
      await recurringService.create(dto, COMPANY_ID);

      expect(prismaMock.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000 },
      );
    });

    it("deve aceitar início e fim no mesmo dia", async () => {
      await expect(
        recurringService.create(
          { ...dto, startDate: endDate, endDate },
          COMPANY_ID,
        ),
      ).resolves.toBeDefined();
    });

    it("deve recusar serviço inativo ou de outra empresa", async () => {
      serviceServiceMock.findActive.mockRejectedValueOnce(
        new NotFoundException(),
      );

      await expect(
        recurringService.create(dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.recurringAppointment.create).not.toHaveBeenCalled();
    });
  });

  describe("remanejamento e cancelamento de um agendamento", () => {
    // Período da recorrência: 2026-10-01 a 2026-11-30.
    const generated = {
      id: "appointment-1",
      companyId: COMPANY_ID,
      recurringAppointmentId: "recurring-1",
      status: "SCHEDULED",
    };
    const reschedule = (startAt: string) =>
      recurringService.rescheduleAppointment(
        "recurring-1",
        "appointment-1",
        { startAt: new Date(startAt) },
        COMPANY_ID,
      );

    beforeEach(() => {
      appointmentServiceMock.findOne.mockResolvedValue(generated);
    });

    it("deve remarcar e mover o vencimento na mesma transação", async () => {
      const startAt = new Date("2026-10-08T10:00:00.000Z");

      await reschedule(startAt.toISOString());

      expect(
        appointmentServiceMock.rescheduleFromRecurrence,
      ).toHaveBeenCalledWith(prismaMock, generated, startAt, {
        allowReplacement: false,
      });
      expect(paymentServiceMock.moveDueDate).toHaveBeenCalledWith(
        prismaMock,
        "appointment-1",
        startAt,
        "UTC",
      );
      // Uma sessão remanejada pela clínica é anunciada (mensagem automática).
      expect(eventsMock.emit).toHaveBeenCalledWith("appointment.rescheduled", {
        appointmentId: "appointment-1",
        companyId: COMPANY_ID,
      });
    });

    it("sessão de pacote: autoriza a reposição (falta e aula cancelada pela turma)", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue({
        ...stored,
        clientPlanId: "client-plan-1",
      });
      const startAt = new Date("2026-10-08T10:00:00.000Z");

      await reschedule(startAt.toISOString());

      expect(
        appointmentServiceMock.rescheduleFromRecurrence,
      ).toHaveBeenCalledWith(prismaMock, generated, startAt, {
        allowReplacement: true,
      });
    });

    it("deve aceitar o último dia do período", async () => {
      await expect(
        reschedule("2026-11-30T10:00:00.000Z"),
      ).resolves.not.toThrow();
    });

    it.each(["2026-09-30T10:00:00.000Z", "2026-12-01T10:00:00.000Z"])(
      "deve recusar data fora do período (%s)",
      async (startAt) => {
        await expect(reschedule(startAt)).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(
          appointmentServiceMock.rescheduleFromRecurrence,
        ).not.toHaveBeenCalled();
      },
    );

    it("deve considerar o dia no fuso da empresa", async () => {
      // 01:00 UTC de 01/12 ainda é 30/11 em São Paulo: dentro do período.
      companyServiceMock.getTimeZone.mockResolvedValue("America/Sao_Paulo");

      await expect(
        reschedule("2026-12-01T01:00:00.000Z"),
      ).resolves.not.toThrow();
    });

    it("recorrência antiga sem data final: só o início limita o remanejamento", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue({
        ...stored,
        endDate: null,
      });

      await expect(
        reschedule("2027-06-15T10:00:00.000Z"),
      ).resolves.not.toThrow();
      await expect(
        reschedule("2026-09-30T10:00:00.000Z"),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("deve recusar agendamento de outra recorrência", async () => {
      appointmentServiceMock.findOne.mockResolvedValueOnce({
        ...generated,
        recurringAppointmentId: "recurring-2",
      });

      await expect(
        reschedule("2026-10-08T10:00:00.000Z"),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("deve cancelar um agendamento e o pagamento dele na mesma transação", async () => {
      await recurringService.cancelAppointment(
        "recurring-1",
        "appointment-1",
        COMPANY_ID,
      );

      expect(appointmentServiceMock.cancelFromRecurrence).toHaveBeenCalledWith(
        prismaMock,
        generated,
      );
      expect(
        paymentServiceMock.cancelPendingForAppointment,
      ).toHaveBeenCalledWith(prismaMock, "appointment-1");
      expect(eventsMock.emit).toHaveBeenCalledWith("appointment.cancelled", {
        appointmentId: "appointment-1",
        companyId: COMPANY_ID,
      });
    });

    it("deve recusar cancelar agendamento de outra recorrência", async () => {
      appointmentServiceMock.findOne.mockResolvedValueOnce({
        ...generated,
        recurringAppointmentId: "recurring-2",
      });

      await expect(
        recurringService.cancelAppointment(
          "recurring-1",
          "appointment-1",
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(
        paymentServiceMock.cancelPendingForAppointment,
      ).not.toHaveBeenCalled();
    });

    it("deve recusar remanejamento em recorrência cancelada", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce({
        ...stored,
        isActive: false,
      });

      await expect(
        reschedule("2026-10-08T10:00:00.000Z"),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe("reposição numa turma fixa", () => {
    const generated = {
      id: "appointment-1",
      recurringAppointmentId: "recurring-1",
      clientId: "client-1",
      serviceId: "service-1",
      status: "CANCELLED",
      cancelReason: "CLASS_SESSION_CANCELLED",
    };
    const slot = { classGroup: { id: "group-2" }, startAt: new Date() };
    const classSession = { id: "session-2", professionalId: "professional-2" };
    const replace = (startAt = "2026-10-08T10:00:00.000Z") =>
      recurringService.replaceInClassGroup(
        "recurring-1",
        "appointment-1",
        { classGroupId: "group-2", startAt: new Date(startAt) },
        COMPANY_ID,
      );

    beforeEach(() => {
      appointmentServiceMock.findOne.mockResolvedValue(generated);
      classSessionServiceMock.resolveClassGroupSlot.mockResolvedValue(slot);
      classSessionServiceMock.reserveSeat.mockResolvedValue(classSession);
      prismaMock.recurringAppointment.findFirst.mockResolvedValue({
        ...stored,
        clientPlanId: "client-plan-1",
      });
    });

    it("confere a turma pelo serviço da aula, reserva a vaga e leva a aula para a sessão", async () => {
      const startAt = new Date("2026-10-08T10:00:00.000Z");

      await replace();

      expect(
        classSessionServiceMock.resolveClassGroupSlot,
      ).toHaveBeenCalledWith(
        "group-2",
        { serviceId: "service-1", startAt },
        COMPANY_ID,
        "UTC",
      );
      expect(classSessionServiceMock.reserveSeat).toHaveBeenCalledWith(
        prismaMock,
        slot,
        "client-1",
      );
      expect(
        appointmentServiceMock.rescheduleFromRecurrence,
      ).toHaveBeenCalledWith(prismaMock, generated, startAt, {
        allowReplacement: true,
        classSession,
      });
      expect(paymentServiceMock.moveDueDate).toHaveBeenCalledWith(
        prismaMock,
        "appointment-1",
        startAt,
        "UTC",
      );
    });

    it("recorrência avulsa: sem reposição, só o remanejamento de aula futura", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue(stored);

      await replace();

      expect(
        appointmentServiceMock.rescheduleFromRecurrence,
      ).toHaveBeenCalledWith(prismaMock, generated, anyDate, {
        allowReplacement: false,
        classSession,
      });
    });

    it("recusa data fora do período antes de conferir a turma", async () => {
      await expect(replace("2026-12-01T10:00:00.000Z")).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(
        classSessionServiceMock.resolveClassGroupSlot,
      ).not.toHaveBeenCalled();
    });

    it("sem vaga na sessão, não move a aula nem o pagamento", async () => {
      classSessionServiceMock.reserveSeat.mockRejectedValueOnce(
        new ConflictException("A sessão está cheia (3 vagas)"),
      );

      await expect(replace()).rejects.toBeInstanceOf(ConflictException);
      expect(
        appointmentServiceMock.rescheduleFromRecurrence,
      ).not.toHaveBeenCalled();
      expect(paymentServiceMock.moveDueDate).not.toHaveBeenCalled();
    });
  });

  describe("saída da turma", () => {
    const inClass = { ...stored, classGroupId: "group-1", classLeftAt: null };
    const leave = (note?: string) =>
      recurringService.leaveClassGroup("recurring-1", { note }, COMPANY_ID);

    beforeEach(() => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue(inClass);
      prismaMock.recurringAppointment.update.mockResolvedValue(inClass);
    });

    it("recorrência avulsa: grava a saída, encerra a recorrência e cancela aulas e pagamentos", async () => {
      await leave("Mudou de horário");

      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "recurring-1", classLeftAt: null },
          data: {
            classLeftAt: anyDate,
            classLeaveNote: "Mudou de horário",
            isActive: false,
            updatedAt: anyDate,
          },
        }),
      );
      expect(
        appointmentServiceMock.cancelFutureFromClassGroup,
      ).toHaveBeenCalledWith(prismaMock, "recurring-1", "group-1", anyDate);
      expect(
        appointmentServiceMock.cancelFutureFromRecurrence,
      ).toHaveBeenCalledWith(prismaMock, "recurring-1", anyDate);
      expect(
        paymentServiceMock.cancelPendingForRecurrence,
      ).toHaveBeenCalledWith(prismaMock, "recurring-1", anyDate);
    });

    it("recorrência de plano: continua ativa e só as aulas da turma são canceladas", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue({
        ...inClass,
        clientPlanId: "client-plan-1",
      });

      await leave();

      const { data } = prismaMock.recurringAppointment.update.mock
        .calls[0][0] as { data: Record<string, unknown> };
      expect(data.isActive).toBeUndefined();
      expect(data.classLeaveNote).toBeNull();
      expect(
        appointmentServiceMock.cancelFutureFromClassGroup,
      ).toHaveBeenCalled();
      expect(
        appointmentServiceMock.cancelFutureFromRecurrence,
      ).not.toHaveBeenCalled();
    });

    it.each([
      ["cancelada", { isActive: false }, BadRequestException],
      ["fora de turma", { classGroupId: null }, BadRequestException],
      ["que já saiu", { classLeftAt: new Date() }, ConflictException],
    ])("recusa a recorrência %s", async (_, override, error) => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue({
        ...inClass,
        ...override,
      });

      await expect(leave()).rejects.toBeInstanceOf(error);
      expect(prismaMock.recurringAppointment.update).not.toHaveBeenCalled();
    });

    it("duas saídas ao mesmo tempo: a segunda responde 409", async () => {
      prismaMock.recurringAppointment.update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Record not found", {
          code: "P2025",
          clientVersion: "test",
        }),
      );

      await expect(leave()).rejects.toThrow("O aluno já saiu da turma");
      expect(
        appointmentServiceMock.cancelFutureFromClassGroup,
      ).not.toHaveBeenCalled();
    });

    it("recorrência de outra empresa responde 404", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue(null);

      await expect(leave()).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("agenda de plano contratado", () => {
    // Um ano inteiro: bem além do limite de 60 dias da recorrência avulsa.
    const schedule = {
      clientPlanId: "client-plan-1",
      clientId: "client-1",
      professionalId: "professional-1",
      serviceId: "service-1",
      startDate: new Date("2026-10-01"),
      endDate: new Date("2027-09-30"),
      days: [
        { weekDay: "TUESDAY" as const, startTime: "14:00", endTime: "15:00" },
      ],
    };
    // A transação vem da contratação; aqui basta um objeto com as mesmas tabelas.
    const tx = prismaMock as never;

    it("deve gravar o vínculo com a contratação e gerar o período inteiro", async () => {
      await recurringService.createForClientPlan(
        tx,
        schedule,
        COMPANY_ID,
        "UTC",
      );

      expect(prismaMock.recurringAppointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientPlanId: "client-plan-1",
            companyId: COMPANY_ID,
            endDate: schedule.endDate,
          }) as unknown,
        }),
      );
      // Terças de 2026-10-06 a 2027-09-28: 52 semanas.
      expect(generatedOccurrences()).toHaveLength(52);
      expect(generatedOccurrences().at(-1)).toBe("2027-09-28T14:00:00.000Z");
    });

    it("não deve gerar pagamento por agendamento nem abrir transação própria", async () => {
      await recurringService.createForClientPlan(
        tx,
        schedule,
        COMPANY_ID,
        "UTC",
      );

      expect(
        paymentServiceMock.createPendingForAppointments,
      ).not.toHaveBeenCalled();
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("não deve exigir preço do serviço", async () => {
      serviceServiceMock.findActive.mockResolvedValueOnce({
        duration: 60,
        price: null,
      });

      await expect(
        recurringService.createForClientPlan(tx, schedule, COMPANY_ID, "UTC"),
      ).resolves.toBeDefined();
    });

    it("deve manter as regras de agenda: dia menor que a duração do serviço", async () => {
      await expect(
        recurringService.createForClientPlan(
          tx,
          {
            ...schedule,
            days: [
              { weekDay: "TUESDAY", startTime: "14:00", endTime: "14:30" },
            ],
          },
          COMPANY_ID,
          "UTC",
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.recurringAppointment.create).not.toHaveBeenCalled();
    });

    it("deve encerrar as agendas do plano e cancelar os agendamentos futuros", async () => {
      prismaMock.recurringAppointment.findMany.mockResolvedValueOnce([
        { id: "recurring-1" },
        { id: "recurring-2" },
      ]);

      await recurringService.endForClientPlan(tx, "client-plan-1", COMPANY_ID);

      expect(prismaMock.recurringAppointment.findMany).toHaveBeenCalledWith({
        where: {
          clientPlanId: "client-plan-1",
          companyId: COMPANY_ID,
          isActive: true,
        },
        select: { id: true },
      });
      expect(prismaMock.recurringAppointment.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["recurring-1", "recurring-2"] } },
        data: { isActive: false, updatedAt: anyDate },
      });
      expect(
        appointmentServiceMock.cancelFutureFromRecurrence,
      ).toHaveBeenCalledTimes(2);
      expect(
        appointmentServiceMock.cancelFutureFromRecurrence,
      ).toHaveBeenCalledWith(prismaMock, "recurring-2", anyDate);
    });

    it("deve recusar encerrar isoladamente a recorrência de um plano", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce({
        ...stored,
        clientPlanId: "client-plan-1",
      });

      await expect(
        recurringService.update("recurring-1", { isActive: false }, COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.recurringAppointment.update).not.toHaveBeenCalled();
    });

    it("deve permitir mudar a observação da recorrência de um plano", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce({
        ...stored,
        clientPlanId: "client-plan-1",
      });

      await expect(
        recurringService.update(
          "recurring-1",
          { note: "preferência por manhã" },
          COMPANY_ID,
        ),
      ).resolves.toBeDefined();
    });
  });

  describe("update", () => {
    it("deve lançar NotFoundException para recorrência de outra empresa", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce(null);

      await expect(
        recurringService.update("recurring-1", { isActive: false }, COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("encaixe em turma fixa", () => {
    const reserved = [
      {
        startAt: new Date("2026-10-06T14:00:00.000Z"),
        endAt: new Date("2026-10-06T15:00:00.000Z"),
        classSessionId: "session-1",
      },
    ];

    beforeEach(() => {
      classSessionServiceMock.reserveForOccurrences.mockResolvedValue(reserved);
    });

    it("confere os dias na turma, grava a turma e gera os agendamentos nas sessões reservadas", async () => {
      await recurringService.create(
        { ...dto, classGroupId: "group-1" },
        COMPANY_ID,
      );

      expect(
        classSessionServiceMock.ensureRecurrenceFitsClassGroup,
      ).toHaveBeenCalledWith(
        "group-1",
        expect.objectContaining({ serviceId: "service-1", days: dto.days }),
        COMPANY_ID,
      );
      expect(prismaMock.recurringAppointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ classGroupId: "group-1" }) as unknown,
        }),
      );
      // As ocorrências geradas vão para a reserva, dentro da mesma transação.
      const [, groupId, occurrences] = classSessionServiceMock
        .reserveForOccurrences.mock.calls[0] as [unknown, string, unknown[]];
      expect(groupId).toBe("group-1");
      expect(occurrences.length).toBeGreaterThan(0);
      expect(appointmentServiceMock.createFromRecurrence.mock.calls[0][2]).toBe(
        reserved,
      );
    });

    it("não grava nada quando os dias não cabem na turma", async () => {
      classSessionServiceMock.ensureRecurrenceFitsClassGroup.mockRejectedValueOnce(
        new BadRequestException(
          "A turma não tem horário na terça-feira às 14:00",
        ),
      );

      await expect(
        recurringService.create(
          { ...dto, classGroupId: "group-1" },
          COMPANY_ID,
        ),
      ).rejects.toThrow("A turma não tem horário");
      expect(prismaMock.recurringAppointment.create).not.toHaveBeenCalled();
    });

    it("sem turma, não confere nem reserva sessões", async () => {
      await recurringService.create(dto, COMPANY_ID);

      expect(
        classSessionServiceMock.ensureRecurrenceFitsClassGroup,
      ).not.toHaveBeenCalled();
      expect(
        classSessionServiceMock.reserveForOccurrences,
      ).not.toHaveBeenCalled();
    });

    describe("outras turmas do mesmo serviço", () => {
      const thursday = [
        { weekDay: "THURSDAY" as const, startTime: "19:00", endTime: "20:00" },
      ];
      const split = {
        ...dto,
        classGroupId: "group-1",
        otherClassGroups: [
          {
            classGroupId: "group-2",
            professionalId: "professional-2",
            days: thursday,
          },
        ],
      };

      it("cria uma recorrência por turma, com as cobranças de cada uma, na mesma transação", async () => {
        await recurringService.create(split, COMPANY_ID);

        expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
        expect(prismaMock.recurringAppointment.create).toHaveBeenCalledTimes(2);
        expect(prismaMock.recurringAppointment.create).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              classGroupId: "group-2",
              professionalId: "professional-2",
              clientId: dto.clientId,
              serviceId: dto.serviceId,
            }) as unknown,
          }),
        );
        // A outra turma é conferida com o serviço da recorrência e o profissional dela.
        expect(
          classSessionServiceMock.ensureRecurrenceFitsClassGroup,
        ).toHaveBeenCalledWith(
          "group-2",
          expect.objectContaining({
            serviceId: dto.serviceId,
            professionalId: "professional-2",
            days: thursday,
          }),
          COMPANY_ID,
        );
        expect(
          paymentServiceMock.createPendingForAppointments,
        ).toHaveBeenCalledTimes(2);
      });

      it.each([
        [
          "sem a turma principal",
          { ...split, classGroupId: undefined },
          "Escolha a turma principal",
        ],
        [
          "com a mesma turma duas vezes",
          {
            ...split,
            otherClassGroups: [
              { ...split.otherClassGroups[0], classGroupId: "group-1" },
            ],
          },
          "A mesma turma aparece duas vezes",
        ],
      ])("recusa %s, sem gravar nada", async (_caso, input, message) => {
        await expect(
          recurringService.create(input, COMPANY_ID),
        ).rejects.toThrow(message);
        expect(prismaMock.recurringAppointment.create).not.toHaveBeenCalled();
      });
    });

    it("a agenda a combinar só grava a agenda: sem dias, sem aulas e com a cota", async () => {
      serviceServiceMock.findActive.mockResolvedValueOnce({
        name: "Pilates",
        duration: 60,
        price: 100,
        allowsClasses: true,
      });

      await recurringService.createForClientPlan(
        prismaMock as never,
        {
          clientPlanId: "client-plan-1",
          clientId: "client-1",
          professionalId: "professional-1",
          serviceId: "service-1",
          startDate: new Date("2026-10-01"),
          endDate: new Date("2026-10-31"),
          weeklyQuota: 2,
        },
        COMPANY_ID,
        "UTC",
      );

      expect(prismaMock.recurringAppointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientPlanId: "client-plan-1",
            weeklyQuota: 2,
            companyId: COMPANY_ID,
          }) as unknown,
        }),
      );
      expect(
        appointmentServiceMock.createFromRecurrence,
      ).not.toHaveBeenCalled();
    });

    it("recusa a agenda a combinar de serviço que não aceita turma", async () => {
      serviceServiceMock.findActive.mockResolvedValueOnce({
        name: "Massagem",
        duration: 60,
        price: 100,
        allowsClasses: false,
      });

      await expect(
        recurringService.createForClientPlan(
          prismaMock as never,
          {
            clientPlanId: "client-plan-1",
            clientId: "client-1",
            professionalId: "professional-1",
            serviceId: "service-1",
            startDate: new Date("2026-10-01"),
            endDate: new Date("2026-10-31"),
            weeklyQuota: 2,
          },
          COMPANY_ID,
          "UTC",
        ),
      ).rejects.toThrow("o serviço precisa aceitar turmas");
    });

    it("a agenda de plano também pode ser encaixada na turma", async () => {
      await recurringService.createForClientPlan(
        prismaMock as never,
        {
          clientPlanId: "client-plan-1",
          clientId: "client-1",
          professionalId: "professional-1",
          serviceId: "service-1",
          startDate: new Date("2026-10-01"),
          endDate: new Date("2026-10-31"),
          days: dto.days,
          classGroupId: "group-1",
        },
        COMPANY_ID,
        "UTC",
      );

      expect(
        classSessionServiceMock.ensureRecurrenceFitsClassGroup,
      ).toHaveBeenCalled();
      expect(
        classSessionServiceMock.reserveForOccurrences,
      ).toHaveBeenCalledWith(prismaMock, "group-1", expect.any(Array), "UTC");
      // A agenda de plano não gera pagamento por agendamento, com ou sem turma.
      expect(
        paymentServiceMock.createPendingForAppointments,
      ).not.toHaveBeenCalled();
    });
  });

  describe("changeClassGroup (troca de turma)", () => {
    // Terça 14h na turma 1 → quinta 15h na turma 2 (fuso UTC nos testes).
    const inClass = {
      ...stored,
      classGroupId: "group-1",
      classLeftAt: null,
    };
    const thursday = [
      { weekDay: "THURSDAY" as const, startTime: "15:00", endTime: "16:00" },
    ];
    const tuesday = (id: string, iso: string) => ({
      id,
      clientId: "client-1",
      serviceId: "service-1",
      startAt: new Date(iso),
    });

    beforeEach(() => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue(inClass);
      prismaMock.recurringAppointment.update.mockResolvedValue({
        ...inClass,
        classGroupId: "group-2",
      });
      prismaMock.classGroup.findFirst.mockResolvedValue({
        professionalId: "professional-2",
      });
      prismaMock.appointment.findMany.mockResolvedValue([
        tuesday("a-06", "2026-10-06T14:00:00.000Z"),
        tuesday("a-13", "2026-10-13T14:00:00.000Z"),
      ]);
      classSessionServiceMock.resolveClassGroupSlot.mockImplementation(
        (_id: string, { startAt }: { startAt: Date }) => ({ startAt }),
      );
      classSessionServiceMock.reserveSeat.mockResolvedValue({
        id: "session-new",
        professionalId: "professional-2",
      });
    });

    it("leva as aulas futuras da turma antiga para o dia novo da mesma semana e grava a turma nova", async () => {
      await recurringService.changeClassGroup(
        "recurring-1",
        { classGroupId: "group-2", days: thursday },
        COMPANY_ID,
      );

      // Só as aulas futuras ainda na turma antiga.
      expect(prismaMock.appointment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            recurringAppointmentId: "recurring-1",
            classSession: { classGroupId: "group-1" },
          }) as unknown,
        }),
      );
      // Mesmo agendamento, na quinta da mesma semana, na sessão da turma nova.
      expect(
        appointmentServiceMock.rescheduleFromRecurrence,
      ).toHaveBeenCalledWith(
        prismaMock,
        expect.objectContaining({ id: "a-06" }),
        new Date("2026-10-08T15:00:00.000Z"),
        {
          classSession: { id: "session-new", professionalId: "professional-2" },
        },
      );
      expect(paymentServiceMock.moveDueDate).toHaveBeenCalledTimes(2);
      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "recurring-1" },
          data: expect.objectContaining({
            classGroupId: "group-2",
            professionalId: "professional-2",
            days: expect.objectContaining({ deleteMany: {} }) as unknown,
          }) as unknown,
        }),
      );
      expect(prismaMock.appointment.updateMany).not.toHaveBeenCalled();
    });

    it("cancela pela clínica a aula sem dia novo no período (fica para reposição no plano)", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValue({
        ...inClass,
        endDate: new Date("2026-10-07"),
      });

      await recurringService.changeClassGroup(
        "recurring-1",
        { classGroupId: "group-2", days: thursday },
        COMPANY_ID,
      );

      // Terça 06/10 → quinta 08/10, depois do fim (07/10).
      expect(prismaMock.appointment.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["a-06", "a-13"] } },
        data: expect.objectContaining({
          status: "CANCELLED",
          cancelReason: "CLASS_LEFT",
        }) as unknown,
      });
      expect(paymentServiceMock.cancelPendingForRecurrence).toHaveBeenCalled();
      expect(
        appointmentServiceMock.rescheduleFromRecurrence,
      ).not.toHaveBeenCalled();
    });

    it("na mesma turma, troca só os dias (o profissional continua)", async () => {
      prismaMock.classGroup.findFirst.mockResolvedValue({
        professionalId: "professional-1",
      });

      await recurringService.changeClassGroup(
        "recurring-1",
        { classGroupId: "group-1", days: thursday },
        COMPANY_ID,
      );

      expect(
        appointmentServiceMock.rescheduleFromRecurrence,
      ).toHaveBeenCalledTimes(2);
      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            classGroupId: "group-1",
            professionalId: "professional-1",
          }) as unknown,
        }),
      );
    });

    it("leva a data da aula no erro (ex.: sessão cheia)", async () => {
      classSessionServiceMock.reserveSeat.mockRejectedValueOnce(
        new ConflictException("A sessão está cheia (4 vagas)"),
      );

      await expect(
        recurringService.changeClassGroup(
          "recurring-1",
          { classGroupId: "group-2", days: thursday },
          COMPANY_ID,
        ),
      ).rejects.toThrow("Aula de 08/10/2026 às 15:00: A sessão está cheia");
    });

    it.each([
      [
        "a mesma turma com os mesmos dias",
        { classGroupId: "group-1", days: dto.days },
        "Mude a turma ou algum dos dias",
      ],
      [
        "outra quantidade de dias",
        { classGroupId: "group-2", days: [...thursday, ...dto.days] },
        "Escolha 1 dia na turma nova",
      ],
    ])("recusa %s, sem mexer em nada", async (_caso, input, message) => {
      await expect(
        recurringService.changeClassGroup("recurring-1", input, COMPANY_ID),
      ).rejects.toThrow(message);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("recusa quem não está em turma ou já saiu dela", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce({
        ...stored,
        classGroupId: null,
      });
      await expect(
        recurringService.changeClassGroup(
          "recurring-1",
          { classGroupId: "group-2", days: thursday },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce({
        ...inClass,
        classLeftAt: new Date("2026-09-20"),
      });
      await expect(
        recurringService.changeClassGroup(
          "recurring-1",
          { classGroupId: "group-2", days: thursday },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });
  describe("endForClientPlanAt (troca de plano)", () => {
    it("termina as agendas na véspera, encerra a que nem começou e cancela as aulas da troca em diante", async () => {
      prismaMock.recurringAppointment.findMany.mockResolvedValueOnce([
        { id: "fixed", startDate: new Date("2026-09-01") },
        { id: "later", startDate: new Date("2026-10-20") },
      ]);
      const lastDay = new Date("2026-10-14");
      const from = new Date("2026-10-15T00:00:00.000Z");

      await recurringService.endForClientPlanAt(
        prismaMock as never,
        "client-plan-1",
        lastDay,
        from,
        COMPANY_ID,
      );

      expect(prismaMock.recurringAppointment.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["later"] } },
        data: { isActive: false, updatedAt: anyDate },
      });
      expect(prismaMock.recurringAppointment.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["fixed"] } },
        data: { endDate: lastDay, updatedAt: anyDate },
      });
      for (const id of ["fixed", "later"]) {
        expect(
          appointmentServiceMock.cancelFutureFromRecurrence,
        ).toHaveBeenCalledWith(prismaMock, id, from);
      }
    });
  });

  describe("agenda de plano: dias fixos ↔ a combinar", () => {
    // Hoje (relógio fixo): quarta, 30/09/2026, em UTC.
    const day = (weekDay: string, hhmm: string, end: string) => ({
      id: `day-${weekDay}`,
      recurringAppointmentId: "recurring-1",
      weekDay,
      startTime: new Date(`1970-01-01T${hhmm}:00.000Z`),
      endTime: new Date(`1970-01-01T${end}:00.000Z`),
    });
    const planFixed = {
      ...stored,
      startDate: new Date("2026-09-01"),
      clientPlanId: "client-plan-1",
      weeklyQuota: null,
      endDate: new Date("2027-03-31"),
      days: [
        day("TUESDAY", "14:00", "15:00"),
        day("THURSDAY", "14:00", "15:00"),
      ],
    };
    const flexibleRow = {
      ...stored,
      id: "flex-1",
      clientPlanId: "client-plan-1",
      weeklyQuota: 1,
      startDate: new Date("2026-09-01"),
      endDate: new Date("2027-03-31"),
      days: [],
    };

    beforeEach(() => {
      // Respostas "uma vez" de outro teste não podem sobrar para estes.
      prismaMock.recurringAppointment.findFirst.mockReset();
      prismaMock.recurringAppointment.findFirst.mockResolvedValue(stored);
      prismaMock.recurringAppointment.create.mockReset();
      prismaMock.recurringAppointment.create.mockResolvedValue(stored);
      prismaMock.clientPlan.findFirst.mockReset();
      prismaMock.clientPlan.findFirst.mockResolvedValue({
        cancelledAt: null,
        endDate: new Date("2027-03-31"),
      });
      serviceServiceMock.findActive.mockResolvedValue({
        name: "Pilates",
        duration: 60,
        price: 100,
        allowsClasses: true,
      });
    });

    it("passa a terça para a combinar: cancela só as aulas futuras de terça e cria a cota de 1", async () => {
      prismaMock.recurringAppointment.findFirst
        .mockResolvedValueOnce(planFixed) // a agenda fixa
        .mockResolvedValueOnce(null) // sem agenda a combinar ainda
        .mockResolvedValueOnce(planFixed); // devolve a agenda
      prismaMock.appointment.findMany.mockResolvedValueOnce([
        { id: "tue", startAt: new Date("2026-10-06T14:00:00.000Z") },
        { id: "thu", startAt: new Date("2026-10-08T14:00:00.000Z") },
      ]);

      await recurringService.releaseToFlexible(
        "recurring-1",
        {
          days: [{ weekDay: "TUESDAY", startTime: "14:00", endTime: "15:00" }],
        },
        COMPANY_ID,
      );

      expect(prismaMock.appointment.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ["tue"] } },
        data: { status: "CANCELLED", updatedAt: anyDate },
      });
      // Fica só a quinta; a agenda continua ativa.
      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith({
        where: { id: "recurring-1" },
        data: {
          days: {
            deleteMany: {},
            create: [
              {
                weekDay: "THURSDAY",
                startTime: new Date("1970-01-01T14:00:00.000Z"),
                endTime: new Date("1970-01-01T15:00:00.000Z"),
              },
            ],
          },
          updatedAt: anyDate,
        },
      });
      expect(prismaMock.recurringAppointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            clientPlanId: "client-plan-1",
            weeklyQuota: 1,
            startDate: new Date("2026-09-30T00:00:00.000Z"),
          }) as unknown,
        }),
      );
    });

    it("com agenda a combinar de antes: ela termina ontem, a nova começa hoje com a soma e leva as aulas encaixadas", async () => {
      prismaMock.recurringAppointment.findFirst
        .mockResolvedValueOnce(planFixed)
        .mockResolvedValueOnce(flexibleRow)
        .mockResolvedValueOnce(planFixed);
      prismaMock.appointment.findMany.mockResolvedValueOnce([]);
      prismaMock.recurringAppointment.create.mockResolvedValueOnce({
        ...flexibleRow,
        id: "flex-2",
        weeklyQuota: 2,
      });

      await recurringService.releaseToFlexible(
        "recurring-1",
        {
          days: [{ weekDay: "TUESDAY", startTime: "14:00", endTime: "15:00" }],
        },
        COMPANY_ID,
      );

      expect(prismaMock.recurringAppointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ weeklyQuota: 2 }) as unknown,
        }),
      );
      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith({
        where: { id: "flex-1" },
        data: {
          endDate: new Date("2026-09-29T00:00:00.000Z"),
          isActive: false,
          updatedAt: anyDate,
        },
      });
      expect(prismaMock.appointment.updateMany).toHaveBeenCalledWith({
        where: {
          recurringAppointmentId: "flex-1",
          startAt: { gte: new Date("2026-09-30T00:00:00.000Z") },
        },
        data: { recurringAppointmentId: "flex-2", updatedAt: anyDate },
      });
    });

    it("liberando todos os dias, a agenda fixa é encerrada", async () => {
      prismaMock.recurringAppointment.findFirst
        .mockResolvedValueOnce(planFixed)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(planFixed);
      prismaMock.appointment.findMany.mockResolvedValueOnce([]);

      await recurringService.releaseToFlexible(
        "recurring-1",
        {
          days: [
            { weekDay: "TUESDAY", startTime: "14:00", endTime: "15:00" },
            { weekDay: "THURSDAY", startTime: "14:00", endTime: "15:00" },
          ],
        },
        COMPANY_ID,
      );

      // Termina na véspera e guarda os dias (não há deleteMany).
      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith({
        where: { id: "recurring-1" },
        data: {
          isActive: false,
          endDate: new Date("2026-09-29T00:00:00.000Z"),
          updatedAt: anyDate,
        },
      });
      expect(prismaMock.recurringAppointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ weeklyQuota: 2 }) as unknown,
        }),
      );
    });

    it.each([
      [
        "dia que não está na agenda",
        planFixed,
        { cancelledAt: null, endDate: new Date("2027-03-31") },
        "Escolha dias que estão na agenda",
      ],
      [
        "contratação cancelada",
        planFixed,
        { cancelledAt: new Date(), endDate: new Date("2027-03-31") },
        "contratação vigente",
      ],
      [
        "recorrência avulsa",
        { ...planFixed, clientPlanId: null },
        null,
        "não é de uma contratação",
      ],
    ])("recusa liberar: %s", async (_caso, recurring, plan, message) => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce(
        recurring,
      );
      prismaMock.clientPlan.findFirst.mockResolvedValueOnce(plan);

      await expect(
        recurringService.releaseToFlexible(
          "recurring-1",
          {
            // Segunda não está na agenda; nos outros casos, a terça está.
            days: [
              {
                weekDay: message.startsWith("Escolha") ? "MONDAY" : "TUESDAY",
                startTime: "14:00",
                endTime: "15:00",
              },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toThrow(message);
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("fixa um dia da agenda a combinar: cria a agenda fixa e a cota cai para o que sobrou", async () => {
      const quotaTwo = { ...flexibleRow, weeklyQuota: 2 };
      prismaMock.recurringAppointment.findFirst
        .mockResolvedValueOnce(quotaTwo) // a agenda a combinar
        .mockResolvedValueOnce(quotaTwo); // a cota atual
      prismaMock.recurringAppointment.create
        .mockResolvedValueOnce({ ...planFixed, id: "fixed-new" })
        .mockResolvedValueOnce({ ...flexibleRow, id: "flex-2" });

      await recurringService.fixFlexibleDays(
        "flex-1",
        {
          professionalId: "professional-1",
          days: [{ weekDay: "MONDAY", startTime: "09:00", endTime: "10:00" }],
        },
        COMPANY_ID,
      );

      // A agenda fixa nasce hoje, até o fim da contratação.
      expect(prismaMock.recurringAppointment.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          data: expect.objectContaining({
            clientPlanId: "client-plan-1",
            startDate: new Date("2026-09-30T00:00:00.000Z"),
            endDate: new Date("2027-03-31"),
          }) as unknown,
        }),
      );
      expect(prismaMock.recurringAppointment.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          data: expect.objectContaining({ weeklyQuota: 1 }) as unknown,
        }),
      );
      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "flex-1" } }),
      );
    });

    it("agenda que ainda vai começar: a mudança vale do início dela, não de hoje", async () => {
      prismaMock.recurringAppointment.findFirst
        .mockResolvedValueOnce({
          ...planFixed,
          startDate: new Date("2026-10-05"),
        })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(planFixed);
      prismaMock.appointment.findMany.mockResolvedValueOnce([]);

      await recurringService.releaseToFlexible(
        "recurring-1",
        {
          days: [{ weekDay: "TUESDAY", startTime: "14:00", endTime: "15:00" }],
        },
        COMPANY_ID,
      );

      expect(prismaMock.recurringAppointment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            startDate: new Date("2026-10-05"),
          }) as unknown,
        }),
      );
    });

    it("fixando toda a cota de uma agenda a combinar que começou hoje: ela termina na véspera (sem aula prevista)", async () => {
      const startsToday = { ...flexibleRow, startDate: new Date("2026-09-30") };
      prismaMock.recurringAppointment.findFirst
        .mockResolvedValueOnce(startsToday)
        .mockResolvedValueOnce(startsToday);
      prismaMock.recurringAppointment.create.mockResolvedValueOnce({
        ...planFixed,
        id: "fixed-new",
      });

      await recurringService.fixFlexibleDays(
        "flex-1",
        {
          professionalId: "professional-1",
          days: [{ weekDay: "MONDAY", startTime: "09:00", endTime: "10:00" }],
        },
        COMPANY_ID,
      );

      expect(prismaMock.recurringAppointment.update).toHaveBeenCalledWith({
        where: { id: "flex-1" },
        data: {
          isActive: false,
          endDate: new Date("2026-09-29T00:00:00.000Z"),
          updatedAt: anyDate,
        },
      });
    });

    it("recusa fixar mais dias do que a cota", async () => {
      prismaMock.recurringAppointment.findFirst.mockResolvedValueOnce(
        flexibleRow,
      );

      await expect(
        recurringService.fixFlexibleDays(
          "flex-1",
          {
            professionalId: "professional-1",
            days: [
              { weekDay: "MONDAY", startTime: "09:00", endTime: "10:00" },
              { weekDay: "FRIDAY", startTime: "09:00", endTime: "10:00" },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toThrow("Escolha até 1 dia");
    });
  });
});
