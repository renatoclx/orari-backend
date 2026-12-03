import { EventEmitter2 } from "@nestjs/event-emitter";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPANY_ID } from "../../../test/fixtures/authenticated-users";
import { parseTimeOfDay } from "../../common/time/time-of-day";
import { PrismaService } from "../../prisma/prisma.service";
import { AppointmentService } from "../appointment/appointment.service";
import { BusinessHourService } from "../business-hour/business-hour.service";
import { CompanyService } from "../company/company.service";
import { PaymentService } from "../payment/payment.service";
import { PeopleService } from "../people/people.service";
import { ServiceService } from "../service/service.service";
import { ClassSessionService } from "./class-session.service";

const containing = (expected: object): unknown =>
  expect.objectContaining(expected);

// Próxima segunda-feira às 08:00 em São Paulo (11:00 UTC), sempre no futuro.
function nextMondayAt8(): Date {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + 1);
  while (date.getUTCDay() !== 1) {
    date.setUTCDate(date.getUTCDate() + 1);
  }
  date.setUTCHours(11, 0, 0, 0);
  return date;
}

// Os anúncios dos agendamentos (mensagens automáticas) são só registrados.
const eventsMock = { emit: vi.fn() };

describe("ClassSessionService", () => {
  let service: ClassSessionService;
  // Cliente da transação: a trava e as contagens acontecem nele.
  const txMock = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    appointment: { count: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    classSession: { create: vi.fn(), update: vi.fn() },
    // Agendas "a combinar" dos alunos (planLessons); sem nenhuma, avulsos.
    recurringAppointment: { findMany: vi.fn() },
  };
  const prismaMock = {
    $transaction: vi.fn((fn: (tx: typeof txMock) => unknown) => fn(txMock)),
    classGroup: {
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
    },
    classSession: { findFirst: vi.fn(), findMany: vi.fn() },
    appointment: { findMany: vi.fn() },
  };
  const appointmentServiceMock = {
    findOne: vi.fn(),
    // Trava da agenda (pg_advisory_xact_lock); no teste, só registra a chamada.
    lockAgenda: vi.fn(),
    findClassSessionConflicts: vi.fn(),
    createManyInClassSession: vi.fn(),
    attachToClassSession: vi.fn(),
    cancelForClassSession: vi.fn(),
  };
  const paymentServiceMock = { cancelPendingForClassSession: vi.fn() };
  const serviceServiceMock = { findActive: vi.fn() };
  const peopleServiceMock = { findOne: vi.fn() };
  const businessHourServiceMock = { ensureWithinBusinessHours: vi.fn() };
  const companyServiceMock = { getTimeZone: vi.fn() };

  const startAt = nextMondayAt8();
  const endAt = new Date(startAt.getTime() + 50 * 60_000);
  const classGroup = {
    id: "group-1",
    companyId: COMPANY_ID,
    serviceId: "service-1",
    professionalId: "professional-1",
    capacity: 3,
    isActive: true,
    days: [{ weekDay: "MONDAY", startTime: parseTimeOfDay("08:00") }],
  };
  const session = {
    id: "session-1",
    companyId: COMPANY_ID,
    classGroupId: "group-1",
    serviceId: "service-1",
    professionalId: "professional-1",
    startAt,
    endAt,
    capacity: 3,
    overBooking: false,
    cancelledAt: null,
  };
  const locked = { id: "session-1", capacity: 3, cancelledAt: null };

  beforeEach(async () => {
    vi.clearAllMocks();
    txMock.recurringAppointment.findMany.mockResolvedValue([]);
    serviceServiceMock.findActive.mockResolvedValue({
      duration: 50,
      allowsClasses: true,
    });
    peopleServiceMock.findOne.mockResolvedValue({ type: "CLIENT" });
    companyServiceMock.getTimeZone.mockResolvedValue("America/Sao_Paulo");
    prismaMock.classGroup.findFirst.mockResolvedValue(classGroup);
    prismaMock.classGroup.findUniqueOrThrow.mockResolvedValue({
      isActive: true,
    });
    // Com os alunos: o encaixe devolve a sessão atualizada (findOne).
    prismaMock.classSession.findFirst.mockResolvedValue({
      ...session,
      appointments: [],
    });
    txMock.$queryRaw.mockResolvedValue([locked]);
    txMock.appointment.count.mockResolvedValue(1);
    txMock.appointment.findFirst.mockResolvedValue(null);
    txMock.appointment.findMany.mockResolvedValue([]);
    txMock.classSession.create.mockResolvedValue({ id: "session-2" });
    appointmentServiceMock.findClassSessionConflicts.mockResolvedValue([]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClassSessionService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AppointmentService, useValue: appointmentServiceMock },
        { provide: ServiceService, useValue: serviceServiceMock },
        { provide: PeopleService, useValue: peopleServiceMock },
        { provide: BusinessHourService, useValue: businessHourServiceMock },
        { provide: CompanyService, useValue: companyServiceMock },
        { provide: PaymentService, useValue: paymentServiceMock },
        { provide: EventEmitter2, useValue: eventsMock },
      ],
    }).compile();

    service = module.get<ClassSessionService>(ClassSessionService);
  });

  // O corpo do 409 do encaixe em lote (o Nest devolve o objeto como está).
  const responseOf = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(ConflictException);
    return (error as ConflictException).getResponse();
  };

  describe("enrollInClassGroup (encaixe avulso na turma fixa)", () => {
    const dto = {
      clientIds: ["client-1", "client-2"],
      startAt,
      note: "primeira aula",
    };

    it("cria a sessão do horário se faltar, trava, encaixa todos e devolve a sessão", async () => {
      const result = await service.enrollInClassGroup(
        "group-1",
        dto,
        COMPANY_ID,
      );

      // O INSERT ... ON CONFLICT DO NOTHING leva a turma, o horário e as vagas dela.
      const insertValues = txMock.$executeRaw.mock.calls[0].slice(1);
      expect(insertValues).toEqual(
        expect.arrayContaining(["group-1", startAt, endAt, 3]),
      );
      const lockSql = (
        txMock.$queryRaw.mock.calls[0][0] as TemplateStringsArray
      ).join("?");
      expect(lockSql).toContain("FOR UPDATE");
      expect(
        businessHourServiceMock.ensureWithinBusinessHours,
      ).toHaveBeenCalledWith(COMPANY_ID, startAt, endAt);
      const data = {
        companyId: COMPANY_ID,
        classSessionId: "session-1",
        professionalId: "professional-1",
        serviceId: "service-1",
        startAt,
        endAt,
        overBooking: false,
        note: "primeira aula",
      };
      expect(
        appointmentServiceMock.findClassSessionConflicts,
      ).toHaveBeenCalledWith(txMock, data, ["client-1", "client-2"]);
      expect(
        appointmentServiceMock.createManyInClassSession,
      ).toHaveBeenCalledWith(
        txMock,
        data,
        ["client-1", "client-2"],
        expect.any(Map),
      );
      expect(result).toMatchObject({ id: "session-1", occupied: 0 });
    });

    it("recusa horário que não é da turma (400)", async () => {
      await expect(
        service.enrollInClassGroup(
          "group-1",
          { ...dto, startAt: new Date(startAt.getTime() + 30 * 60_000) },
          COMPANY_ID,
        ),
      ).rejects.toThrow("A turma não tem horário em");
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("recusa turma inativa (409) e turma de outra empresa (404)", async () => {
      prismaMock.classGroup.findFirst.mockResolvedValueOnce({
        ...classGroup,
        isActive: false,
      });
      await expect(
        service.enrollInClassGroup("group-1", dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(ConflictException);

      prismaMock.classGroup.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.enrollInClassGroup("group-1", dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("recusa sessão que já começou (400)", async () => {
      await expect(
        service.enrollInClassGroup(
          "group-1",
          { ...dto, startAt: new Date(Date.now() - 60_000) },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("cliente recusado: nenhum agendamento é gravado (409 com o motivo)", async () => {
      peopleServiceMock.findOne.mockImplementation((id: string) =>
        id === "client-2"
          ? Promise.reject(new NotFoundException())
          : { type: "CLIENT" },
      );

      const body = await responseOf(
        service.enrollInClassGroup("group-1", dto, COMPANY_ID),
      );

      expect(body).toMatchObject({
        statusCode: 409,
        message: "Nenhum aluno foi encaixado: 1 recusado",
        errors: [{ clientId: "client-2", message: "Cliente não encontrado" }],
      });
      expect(
        appointmentServiceMock.createManyInClassSession,
      ).not.toHaveBeenCalled();
    });
  });

  describe("enroll (sessão que já existe, em lote)", () => {
    const enroll = (clientIds: string[] = ["client-1"]) =>
      service.enroll("session-1", { clientIds }, COMPANY_ID);

    it("confere as vagas da lista inteira com a sessão travada e grava todos", async () => {
      txMock.appointment.count.mockResolvedValue(1);

      await enroll(["client-1", "client-2"]);

      expect(txMock.appointment.count).toHaveBeenCalledWith({
        where: { classSessionId: "session-1", status: { not: "CANCELLED" } },
      });
      expect(
        appointmentServiceMock.createManyInClassSession,
      ).toHaveBeenCalledWith(
        txMock,
        expect.anything(),
        ["client-1", "client-2"],
        expect.any(Map),
      );
    });

    describe("plano a combinar", () => {
      beforeEach(() => {
        txMock.recurringAppointment.findMany.mockResolvedValue([
          { id: "flex-1", clientId: "client-1", weeklyQuota: 2 },
        ]);
      });

      it("com cota livre na semana, a aula entra pela agenda do plano (sem cobrança)", async () => {
        // 1ª contagem: aulas do plano na semana; 2ª: vagas ocupadas na sessão.
        txMock.appointment.count
          .mockResolvedValueOnce(1)
          .mockResolvedValueOnce(0);

        await enroll(["client-1", "client-2"]);

        // Só a agenda ativa do mesmo serviço, cobrindo a data, de plano não cancelado.
        expect(txMock.recurringAppointment.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              clientId: { in: ["client-1", "client-2"] },
              serviceId: "service-1",
              weeklyQuota: { not: null },
              isActive: true,
              clientPlan: { cancelledAt: null },
            }) as unknown,
          }),
        );
        const [, , , planOf] = appointmentServiceMock.createManyInClassSession
          .mock.calls[0] as [unknown, unknown, unknown, Map<string, string>];
        expect([...planOf]).toEqual([["client-1", "flex-1"]]);
      });

      it("com a cota cheia, recusa o aluno e não grava ninguém", async () => {
        txMock.appointment.count.mockResolvedValueOnce(2);

        const body = await responseOf(enroll(["client-1"]));

        expect(body).toMatchObject({
          errors: [
            {
              clientId: "client-1",
              message: "Limite de aulas semanais do pacote excedido",
            },
          ],
        });
        expect(
          appointmentServiceMock.createManyInClassSession,
        ).not.toHaveBeenCalled();
      });
    });

    it("sem vagas para todos: informa as livres e as pedidas (409)", async () => {
      txMock.appointment.count.mockResolvedValue(2);

      const body = await responseOf(enroll(["client-1", "client-2"]));

      expect(body).toEqual({
        statusCode: 409,
        error: "Conflict",
        message: "A sessão tem 1 vaga livre e foram pedidos 2 alunos",
        available: 1,
        requested: 2,
      });
      expect(
        appointmentServiceMock.createManyInClassSession,
      ).not.toHaveBeenCalled();
    });

    it("junta as recusas de cada aluno, na ordem do pedido, antes de olhar as vagas", async () => {
      // Sessão cheia: as recusas aparecem mesmo assim (vêm antes da conta de vagas).
      txMock.appointment.count.mockResolvedValue(3);
      peopleServiceMock.findOne.mockImplementation((id: string) =>
        id === "client-3" ? { type: "PROFESSIONAL" } : { type: "CLIENT" },
      );
      txMock.appointment.findMany.mockResolvedValue([{ clientId: "client-1" }]);
      appointmentServiceMock.findClassSessionConflicts.mockResolvedValue([
        {
          clientId: "client-2",
          message: "O cliente já possui um agendamento neste horário",
        },
      ]);

      const body = await responseOf(
        enroll(["client-1", "client-2", "client-3", "client-4"]),
      );

      expect(body).toMatchObject({
        message: "Nenhum aluno foi encaixado: 3 recusados",
        errors: [
          { clientId: "client-1", message: "O cliente já está nesta sessão" },
          {
            clientId: "client-2",
            message: "O cliente já possui um agendamento neste horário",
          },
          { clientId: "client-3", message: "A pessoa não é do tipo CLIENT" },
        ],
      });
      // Quem já foi recusado não passa de novo pela agenda.
      expect(
        appointmentServiceMock.findClassSessionConflicts,
      ).toHaveBeenCalledWith(txMock, expect.anything(), [
        "client-2",
        "client-4",
      ]);
      expect(
        appointmentServiceMock.createManyInClassSession,
      ).not.toHaveBeenCalled();
    });

    it("recusa a sessão cancelada (409)", async () => {
      txMock.$queryRaw.mockResolvedValue([
        { ...locked, cancelledAt: new Date() },
      ]);

      await expect(enroll()).rejects.toThrow("A sessão da turma foi cancelada");
    });

    it("recusa sessão de turma fixa inativa (409)", async () => {
      prismaMock.classGroup.findUniqueOrThrow.mockResolvedValue({
        isActive: false,
      });

      await expect(enroll()).rejects.toThrow("A turma está inativa");
    });

    it("na sessão avulsa, os alunos herdam o encaixe do agendamento original", async () => {
      prismaMock.classSession.findFirst.mockResolvedValue({
        ...session,
        classGroupId: null,
        overBooking: true,
        appointments: [],
      });

      await enroll();

      expect(prismaMock.classGroup.findUniqueOrThrow).not.toHaveBeenCalled();
      expect(
        appointmentServiceMock.createManyInClassSession,
      ).toHaveBeenCalledWith(
        txMock,
        containing({ overBooking: true }),
        ["client-1"],
        expect.any(Map),
      );
    });

    it("sessão de outra empresa responde 404", async () => {
      prismaMock.classSession.findFirst.mockResolvedValue(null);

      await expect(enroll()).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("create (agendamento que vira turma)", () => {
    const appointment = {
      id: "appointment-1",
      status: "SCHEDULED",
      classSessionId: null,
      serviceId: "service-1",
      professionalId: "professional-1",
      startAt,
      endAt,
      overBooking: true,
    };

    beforeEach(() => {
      appointmentServiceMock.findOne.mockResolvedValue(appointment);
      prismaMock.classSession.findFirst.mockResolvedValue({
        ...session,
        id: "session-2",
        appointments: [],
      });
    });

    it("cria a sessão avulsa com os dados do agendamento e liga o agendamento", async () => {
      await service.create(
        { appointmentId: "appointment-1", capacity: 4 },
        COMPANY_ID,
      );

      expect(txMock.classSession.create).toHaveBeenCalledWith({
        data: {
          companyId: COMPANY_ID,
          serviceId: "service-1",
          professionalId: "professional-1",
          startAt,
          endAt,
          capacity: 4,
          overBooking: true,
        },
        select: { id: true },
      });
      expect(appointmentServiceMock.attachToClassSession).toHaveBeenCalledWith(
        txMock,
        "appointment-1",
        "session-2",
      );
    });

    it.each([
      ["já é de uma turma", { classSessionId: "session-1" }, ConflictException],
      ["está concluído", { status: "COMPLETED" }, BadRequestException],
      [
        "já começou",
        { startAt: new Date(Date.now() - 60_000) },
        BadRequestException,
      ],
    ])("recusa o agendamento que %s", async (_, change, error) => {
      appointmentServiceMock.findOne.mockResolvedValue({
        ...appointment,
        ...change,
      });

      await expect(
        service.create(
          { appointmentId: "appointment-1", capacity: 4 },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(error);
      expect(txMock.classSession.create).not.toHaveBeenCalled();
    });

    it("recusa serviço que não aceita turma (400)", async () => {
      serviceServiceMock.findActive.mockResolvedValue({
        duration: 50,
        allowsClasses: false,
      });

      await expect(
        service.create(
          { appointmentId: "appointment-1", capacity: 4 },
          COMPANY_ID,
        ),
      ).rejects.toThrow("O serviço não aceita atendimento em turma");
    });
  });

  describe("findOne", () => {
    it("informa as vagas ocupadas (sem os cancelados) e as livres", async () => {
      prismaMock.classSession.findFirst.mockResolvedValue({
        ...session,
        appointments: [
          { id: "a", status: "SCHEDULED" },
          { id: "b", status: "NO_SHOW" },
          { id: "c", status: "CANCELLED" },
        ],
      });

      const result = await service.findOne("session-1", COMPANY_ID);

      expect(result.occupied).toBe(2);
      expect(result.available).toBe(1);
    });
  });

  describe("update (vagas da sessão)", () => {
    beforeEach(() => {
      prismaMock.classSession.findFirst.mockResolvedValue({
        ...session,
        appointments: [],
      });
    });

    it("altera as vagas com a sessão travada", async () => {
      txMock.appointment.count.mockResolvedValue(2);

      await service.update("session-1", { capacity: 2 }, COMPANY_ID);

      expect(txMock.classSession.update).toHaveBeenCalledWith({
        where: { id: "session-1" },
        data: { capacity: 2, updatedAt: expect.any(Date) as unknown },
      });
    });

    it("recusa vagas abaixo do número de alunos (409)", async () => {
      txMock.appointment.count.mockResolvedValue(3);

      await expect(
        service.update("session-1", { capacity: 2 }, COMPANY_ID),
      ).rejects.toThrow("A sessão já tem 3 alunos");
      expect(txMock.classSession.update).not.toHaveBeenCalled();
    });

    it("recusa sessão que já começou (400)", async () => {
      prismaMock.classSession.findFirst.mockResolvedValue({
        ...session,
        startAt: new Date(Date.now() - 60_000),
      });

      await expect(
        service.update("session-1", { capacity: 4 }, COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe("findAll (agenda por sessão)", () => {
    // Domingo, 01/11/2026 às 09:00 em São Paulo; a semana vai de segunda 02/11 a domingo 08/11.
    const from = new Date("2026-11-02T03:00:00.000Z");
    const to = new Date("2026-11-09T03:00:00.000Z");
    const monday = new Date("2026-11-02T11:00:00.000Z");
    const wednesday = new Date("2026-11-04T11:00:00.000Z");
    const pilates = {
      id: "service-1",
      name: "Pilates",
      color: null,
      duration: 50,
    };
    const professional = {
      id: "professional-1",
      name: "Paula",
      photoUrl: null,
    };
    const fixedGroup = {
      ...classGroup,
      name: "Pilates SegQua",
      days: [
        { weekDay: "MONDAY", startTime: parseTimeOfDay("08:00") },
        { weekDay: "WEDNESDAY", startTime: parseTimeOfDay("08:00") },
      ],
      service: pilates,
      professional,
    };
    const existing = {
      ...session,
      startAt: monday,
      endAt: new Date(monday.getTime() + 50 * 60_000),
      cancellationNote: null,
      classGroup: { id: "group-1", name: "Pilates SegQua" },
      service: pilates,
      professional,
      appointments: [
        { id: "a", status: "SCHEDULED", cancelReason: null },
        { id: "b", status: "CANCELLED", cancelReason: null },
      ],
    };
    const findAll = (query: object = {}) =>
      service.findAll({ from, to, ...query }, COMPANY_ID);

    beforeEach(() => {
      vi.setSystemTime(new Date("2026-11-01T12:00:00.000Z"));
      prismaMock.classSession.findMany.mockImplementation(
        (args: { select?: object }) =>
          // Sem select: a listagem das sessões; com select: os horários já ocupados.
          args.select
            ? [{ classGroupId: "group-1", startAt: monday }]
            : [existing],
      );
      prismaMock.classGroup.findMany.mockResolvedValue([fixedGroup]);
      prismaMock.appointment.findMany.mockResolvedValue([]);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("traz a sessão que existe, com as vagas, e o horário vazio da turma", async () => {
      const items = await findAll();

      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({
        id: "session-1",
        startAt: monday,
        occupied: 1,
        available: 2,
      });
      expect(items[1]).toMatchObject({
        id: null,
        classGroup: { id: "group-1", name: "Pilates SegQua" },
        startAt: wednesday,
        endAt: new Date(wednesday.getTime() + 50 * 60_000),
        occupied: 0,
        available: 3,
        appointments: [],
      });
    });

    it("aplica os filtros às sessões e às turmas", async () => {
      const filters = {
        professionalId: "professional-1",
        serviceId: "service-1",
        classGroupId: "group-1",
      };

      await findAll(filters);

      expect(prismaMock.classSession.findMany).toHaveBeenCalledWith(
        containing({
          where: {
            companyId: COMPANY_ID,
            startAt: { gte: from, lt: to },
            ...filters,
          },
        }),
      );
      expect(prismaMock.classGroup.findMany).toHaveBeenCalledWith(
        containing({
          where: {
            companyId: COMPANY_ID,
            isActive: true,
            id: "group-1",
            serviceId: "service-1",
            professionalId: "professional-1",
          },
        }),
      );
    });

    it("sessão cancelada não tem vaga livre", async () => {
      prismaMock.classSession.findMany.mockImplementation(
        (args: { select?: object }) =>
          args.select
            ? [{ classGroupId: "group-1", startAt: monday }]
            : [
                {
                  ...existing,
                  cancelledAt: new Date(),
                  cancellationNote: "Feriado",
                },
              ],
      );

      const [cancelled] = await findAll();

      expect(cancelled).toMatchObject({
        cancellationNote: "Feriado",
        available: 0,
      });
    });

    it("esconde o horário vazio quando o profissional tem outro compromisso nele", async () => {
      prismaMock.appointment.findMany.mockResolvedValue([
        {
          professionalId: "professional-1",
          startAt: new Date(wednesday.getTime() + 30 * 60_000),
          endAt: new Date(wednesday.getTime() + 90 * 60_000),
        },
      ]);

      const items = await findAll();

      expect(items.map((item) => item.id)).toEqual(["session-1"]);
      expect(prismaMock.appointment.findMany).toHaveBeenCalledWith(
        containing({
          where: containing({
            professionalId: { in: ["professional-1"] },
            status: { not: "CANCELLED" },
          }),
        }),
      );
    });

    it("não conta o avulso em encaixe como compromisso: ele divide o horário com a turma", async () => {
      await findAll();

      expect(prismaMock.appointment.findMany).toHaveBeenCalledWith(
        containing({
          where: containing({
            NOT: { classSessionId: null, overBooking: true },
          }),
        }),
      );
    });

    it("não mostra horário vazio no passado", async () => {
      // Terça: a segunda já passou e a quarta continua.
      vi.setSystemTime(new Date("2026-11-03T12:00:00.000Z"));
      prismaMock.classSession.findMany.mockResolvedValue([]);

      const items = await findAll();

      expect(items.map((item) => item.startAt)).toEqual([wednesday]);
    });

    it("ordena pelo início e, no mesmo horário, pelo nome do profissional", async () => {
      prismaMock.classSession.findMany.mockImplementation(
        (args: { select?: object }) =>
          args.select
            ? []
            : [
                {
                  ...existing,
                  id: "session-2",
                  startAt: wednesday,
                  professional: { ...professional, id: "p-2", name: "Ana" },
                },
              ],
      );
      prismaMock.classGroup.findMany.mockResolvedValue([
        { ...fixedGroup, days: [fixedGroup.days[1]] },
      ]);

      const items = await findAll();

      expect(items.map((item) => item.professional.name)).toEqual([
        "Ana",
        "Paula",
      ]);
    });

    it.each([
      ["fim antes do início", { to: from }, "to deve ser posterior a from"],
      [
        "período maior que 31 dias",
        { to: new Date(from.getTime() + 32 * 86_400_000) },
        "no máximo 31 dias",
      ],
    ])("recusa %s (400)", async (_, query, message) => {
      await expect(findAll(query)).rejects.toThrow(message);
      expect(prismaMock.classSession.findMany).not.toHaveBeenCalled();
    });

    it("aceita exatamente 31 dias", async () => {
      await expect(
        findAll({ to: new Date(from.getTime() + 31 * 86_400_000) }),
      ).resolves.toBeDefined();
    });
  });

  describe("cancel (sessão inteira)", () => {
    beforeEach(() => {
      prismaMock.classSession.findFirst.mockResolvedValue({
        ...session,
        appointments: [],
      });
    });

    it("com a sessão travada, grava o cancelamento e cancela agendamentos e pagamentos pendentes", async () => {
      await service.cancel("session-1", { note: "Feriado" }, COMPANY_ID);

      const lockSql = (
        txMock.$queryRaw.mock.calls[0][0] as TemplateStringsArray
      ).join("?");
      expect(lockSql).toContain("FOR UPDATE");
      expect(txMock.classSession.update).toHaveBeenCalledWith({
        where: { id: "session-1" },
        data: {
          cancelledAt: expect.any(Date) as unknown,
          cancellationNote: "Feriado",
          updatedAt: expect.any(Date) as unknown,
        },
      });
      expect(appointmentServiceMock.cancelForClassSession).toHaveBeenCalledWith(
        txMock,
        "session-1",
      );
      expect(
        paymentServiceMock.cancelPendingForClassSession,
      ).toHaveBeenCalledWith(txMock, "session-1");
      // Cada aluno da sessão recebe o aviso (mensagem automática).
      expect(eventsMock.emit).toHaveBeenCalledWith("class-session.cancelled", {
        classSessionId: "session-1",
        companyId: COMPANY_ID,
      });
    });

    it("sem motivo, grava a observação vazia", async () => {
      await service.cancel("session-1", {}, COMPANY_ID);

      expect(txMock.classSession.update).toHaveBeenCalledWith(
        containing({ data: containing({ cancellationNote: null }) }),
      );
    });

    it("recusa a sessão que já começou (400)", async () => {
      prismaMock.classSession.findFirst.mockResolvedValue({
        ...session,
        startAt: new Date(Date.now() - 60_000),
      });

      await expect(service.cancel("session-1", {}, COMPANY_ID)).rejects.toThrow(
        "A sessão já começou: não pode ser cancelada",
      );
      expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it("recusa a sessão já cancelada (409)", async () => {
      txMock.$queryRaw.mockResolvedValueOnce([
        { ...locked, cancelledAt: new Date() },
      ]);

      await expect(
        service.cancel("session-1", {}, COMPANY_ID),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(
        appointmentServiceMock.cancelForClassSession,
      ).not.toHaveBeenCalled();
    });

    it("sessão de outra empresa responde 404", async () => {
      prismaMock.classSession.findFirst.mockResolvedValue(null);

      await expect(
        service.cancel("session-1", {}, COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("reposição numa turma fixa", () => {
    const resolve = (overrides: { serviceId?: string; startAt?: Date } = {}) =>
      service.resolveClassGroupSlot(
        "group-1",
        { serviceId: "service-1", startAt, ...overrides },
        COMPANY_ID,
        "America/Sao_Paulo",
      );

    it("valida a turma e o horário e devolve a vaga a reservar", async () => {
      const slot = await resolve();

      expect(slot).toEqual({ classGroup, startAt, endAt });
      expect(
        businessHourServiceMock.ensureWithinBusinessHours,
      ).toHaveBeenCalledWith(COMPANY_ID, startAt, endAt);
    });

    it("recusa turma de outro serviço (400)", async () => {
      await expect(resolve({ serviceId: "service-2" })).rejects.toThrow(
        "A turma precisa ser do mesmo serviço da aula",
      );
    });

    it("recusa horário que não é da turma (400)", async () => {
      await expect(
        resolve({ startAt: new Date(startAt.getTime() + 3_600_000) }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("recusa turma inativa (409) e de outra empresa (404)", async () => {
      prismaMock.classGroup.findFirst.mockResolvedValueOnce({
        ...classGroup,
        isActive: false,
      });
      await expect(resolve()).rejects.toBeInstanceOf(ConflictException);

      prismaMock.classGroup.findFirst.mockResolvedValueOnce(null);
      await expect(resolve()).rejects.toBeInstanceOf(NotFoundException);
    });

    it("reserva a vaga com a sessão travada e devolve o profissional da turma", async () => {
      await expect(
        service.reserveSeat(
          txMock as never,
          { classGroup, startAt, endAt },
          "client-1",
        ),
      ).resolves.toEqual({ id: "session-1", professionalId: "professional-1" });
      expect(txMock.$executeRaw).toHaveBeenCalled();
    });

    it.each([
      ["cheia", () => txMock.appointment.count.mockResolvedValueOnce(3)],
      [
        "com o cliente já nela",
        () => txMock.appointment.findFirst.mockResolvedValueOnce({ id: "x" }),
      ],
      [
        "cancelada",
        () =>
          txMock.$queryRaw.mockResolvedValueOnce([
            { ...locked, cancelledAt: new Date() },
          ]),
      ],
    ])("recusa a sessão %s (409)", async (_, arrange) => {
      arrange();

      await expect(
        service.reserveSeat(
          txMock as never,
          { classGroup, startAt, endAt },
          "client-1",
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("recorrência e plano na turma", () => {
    describe("ensureRecurrenceFitsClassGroup", () => {
      const recurrence = {
        serviceId: "service-1",
        professionalId: "professional-1",
        days: [{ weekDay: "MONDAY" as const, startTime: "08:00" }],
      };

      it("aceita dias que são horários da turma", async () => {
        await expect(
          service.ensureRecurrenceFitsClassGroup(
            "group-1",
            recurrence,
            COMPANY_ID,
          ),
        ).resolves.toBeUndefined();
        expect(prismaMock.classGroup.findFirst).toHaveBeenCalledWith(
          containing({ where: { id: "group-1", companyId: COMPANY_ID } }),
        );
      });

      it.each([
        [
          "dia que não é da turma",
          { days: [{ weekDay: "TUESDAY" as const, startTime: "08:00" }] },
          "A turma não tem horário na terça-feira às 08:00",
        ],
        [
          "início diferente do da turma",
          { days: [{ weekDay: "MONDAY" as const, startTime: "08:30" }] },
          "A turma não tem horário na segunda-feira às 08:30",
        ],
        [
          "serviço diferente do da turma",
          { serviceId: "service-2" },
          "serviceId e professionalId devem ser os da turma",
        ],
        [
          "profissional diferente do da turma",
          { professionalId: "professional-2" },
          "serviceId e professionalId devem ser os da turma",
        ],
      ])("recusa %s (400)", async (_, change, message) => {
        await expect(
          service.ensureRecurrenceFitsClassGroup(
            "group-1",
            { ...recurrence, ...change },
            COMPANY_ID,
          ),
        ).rejects.toThrow(message);
      });

      it("recusa turma inativa (409) e de outra empresa (404)", async () => {
        prismaMock.classGroup.findFirst.mockResolvedValueOnce({
          ...classGroup,
          isActive: false,
        });
        await expect(
          service.ensureRecurrenceFitsClassGroup(
            "group-1",
            recurrence,
            COMPANY_ID,
          ),
        ).rejects.toBeInstanceOf(ConflictException);

        prismaMock.classGroup.findFirst.mockResolvedValueOnce(null);
        await expect(
          service.ensureRecurrenceFitsClassGroup(
            "group-1",
            recurrence,
            COMPANY_ID,
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
      });
    });

    describe("reserveForOccurrences", () => {
      const occurrences = [
        { startAt, endAt },
        {
          startAt: new Date(startAt.getTime() + 7 * 86_400_000),
          endAt: new Date(endAt.getTime() + 7 * 86_400_000),
        },
      ];

      beforeEach(() => {
        (txMock as Record<string, unknown>).classGroup = {
          findUniqueOrThrow: vi.fn().mockResolvedValue(classGroup),
        };
      });

      it("trava a sessão de cada horário e devolve as ocorrências com a sessão", async () => {
        txMock.$queryRaw
          .mockResolvedValueOnce([locked])
          .mockResolvedValueOnce([{ ...locked, id: "session-2" }]);

        const result = await service.reserveForOccurrences(
          txMock as never,
          "group-1",
          occurrences,
          "America/Sao_Paulo",
        );

        expect(txMock.$executeRaw).toHaveBeenCalledTimes(2);
        expect(result.map((item) => item.classSessionId)).toEqual([
          "session-1",
          "session-2",
        ]);
      });

      it("sem vaga em uma data, recusa citando a data (409)", async () => {
        txMock.appointment.count
          .mockResolvedValueOnce(1)
          .mockResolvedValueOnce(3);

        await expect(
          service.reserveForOccurrences(
            txMock as never,
            "group-1",
            occurrences,
            "America/Sao_Paulo",
          ),
        ).rejects.toThrow(
          /^Sem vaga na turma em \d{2}\/\d{2}\/\d{4} às 08:00$/,
        );
      });

      it("sessão cancelada em uma data, recusa (409)", async () => {
        txMock.$queryRaw.mockResolvedValueOnce([
          { ...locked, cancelledAt: new Date() },
        ]);

        await expect(
          service.reserveForOccurrences(
            txMock as never,
            "group-1",
            occurrences,
            "America/Sao_Paulo",
          ),
        ).rejects.toThrow("foi cancelada");
      });
    });
  });
});
