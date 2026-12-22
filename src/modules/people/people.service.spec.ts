import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { LocalFileStorage } from "../../common/storage/local-file-storage.service";
import { CityService } from "../city/city.service";
import { PlanLimitService } from "../company-access/plan-limit.service";
import { COMPANY_ID } from "../../../test/fixtures/authenticated-users";
import { CreatePeopleDto } from "./dto/create-people.dto";
import { PeopleService } from "./people.service";

const anyDate: unknown = expect.any(Date);

describe("PeopleService", () => {
  let peopleService: PeopleService;
  const prismaMock = {
    // Aceita a lista de operações e também a transação com callback (limite do plano).
    $transaction: vi.fn(
      (operations: Promise<unknown>[] | ((tx: unknown) => unknown)) =>
        typeof operations === "function"
          ? operations(prismaMock)
          : Promise.all(operations),
    ),
    expenseCategory: { findFirst: vi.fn() },
    people: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      delete: vi.fn(),
    },
    // Apagados junto com o cliente na exclusão definitiva (purge).
    contact: { deleteMany: vi.fn() },
    address: { deleteMany: vi.fn() },
    portalAccessLink: { deleteMany: vi.fn() },
  };

  const storageMock = { save: vi.fn(), remove: vi.fn() };
  const cityServiceMock = { findOne: vi.fn() };
  const planLimitMock = { assertWithinLimit: vi.fn() };

  const dto: CreatePeopleDto = {
    name: "Maria",
    document: "52998224725",
    birthDate: new Date("1990-05-20"),
    type: "CLIENT",
  };
  const people = { id: "1", ...dto, companyId: COMPANY_ID, deletedAt: null };
  const principalContact = {
    id: "contact-1",
    type: "MAIN",
    phone: "31999999999",
    email: null,
  };
  const principalAddress = { id: "address-1", street: "Rua da Bahia" };
  // Contagem de vínculos do cliente (deletable): sem nenhum.
  const noLinks = {
    _count: {
      appointmentsAsClient: 0,
      recurringAsClient: 0,
      clientPlans: 0,
      productSales: 0,
      clubSubscriptions: 0,
      anamnesesAsClient: 0,
    },
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    cityServiceMock.findOne.mockResolvedValue({ id: "city-1" });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PeopleService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: LocalFileStorage, useValue: storageMock },
        { provide: CityService, useValue: cityServiceMock },
        { provide: PlanLimitService, useValue: planLimitMock },
      ],
    }).compile();

    peopleService = module.get<PeopleService>(PeopleService);
  });

  describe("create", () => {
    it("deve criar a pessoa na empresa do usuário", async () => {
      prismaMock.people.create.mockResolvedValue(people);

      await expect(peopleService.create(dto, COMPANY_ID)).resolves.toEqual(
        people,
      );
      expect(prismaMock.people.create).toHaveBeenCalledWith({
        data: { ...dto, normalizedName: "maria", companyId: COMPANY_ID },
        omit: {
          normalizedName: true,
          signatureImage: true,
          signatureStyle: true,
        },
      });
    });

    it("deve repassar o registro profissional ao Prisma", async () => {
      prismaMock.people.create.mockResolvedValue(people);

      await peopleService.create(
        { ...dto, professionalRegistration: "Coren 228.054" },
        COMPANY_ID,
      );

      expect(prismaMock.people.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            professionalRegistration: "Coren 228.054",
          }) as unknown,
        }),
      );
    });

    it("deve lançar ConflictException para documento repetido na empresa", async () => {
      prismaMock.people.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
        }),
      );

      await expect(
        peopleService.create(dto, COMPANY_ID),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("cadastro completo", () => {
    const address = {
      type: "MAIN" as const,
      cep: "30130000",
      street: "Rua da Bahia",
      number: "100",
      cityId: "city-1",
    };

    beforeEach(() => {
      prismaMock.people.create.mockResolvedValue(people);
    });

    it("deve gravar o telefone principal à parte e a lista em lote, na mesma escrita", async () => {
      await peopleService.create(
        {
          ...dto,
          note: "Prefere manhã",
          phone: "31999999999",
          contacts: [
            { type: "MESSAGE", phone: "3133334444" },
            { type: "BRANCH", email: "filial@orari.local", isPrincipal: false },
          ],
          addresses: [{ ...address, isPrincipal: true }],
        },
        COMPANY_ID,
      );

      expect(prismaMock.people.create).toHaveBeenCalledTimes(1);
      expect(prismaMock.people.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          note: "Prefere manhã",
          companyId: COMPANY_ID,
          contacts: {
            create: { type: "MAIN", phone: "31999999999", isPrincipal: true },
            createMany: {
              data: [
                {
                  type: "MESSAGE",
                  phone: "3133334444",
                  email: undefined,
                  isPrincipal: false,
                },
                {
                  type: "BRANCH",
                  phone: undefined,
                  email: "filial@orari.local",
                  isPrincipal: false,
                },
              ],
            },
          },
          addresses: {
            createMany: {
              data: [
                expect.objectContaining({
                  cep: "30130000",
                  cityId: "city-1",
                  isPrincipal: true,
                }),
              ],
            },
          },
        }) as unknown,
        omit: {
          normalizedName: true,
          signatureImage: true,
          signatureStyle: true,
        },
      });
    });

    it("não deve repassar telefone, contacts nem addresses como colunas da pessoa", async () => {
      await peopleService.create(
        { ...dto, phone: "31999999999", contacts: [], addresses: [] },
        COMPANY_ID,
      );

      const { data } = prismaMock.people.create.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(data).not.toHaveProperty("phone");
      expect(data.addresses).toBeUndefined();
      expect(data.contacts).toEqual({
        create: { type: "MAIN", phone: "31999999999", isPrincipal: true },
      });
    });

    it("sem telefone nem listas, grava só a pessoa, como antes", async () => {
      await peopleService.create(dto, COMPANY_ID);

      const { data } = prismaMock.people.create.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(data.contacts).toBeUndefined();
      expect(data.addresses).toBeUndefined();
      expect(cityServiceMock.findOne).not.toHaveBeenCalled();
    });

    it("deve permitir um contato principal na lista quando não há telefone", async () => {
      await expect(
        peopleService.create(
          {
            ...dto,
            contacts: [
              { type: "MAIN", phone: "31999999999", isPrincipal: true },
            ],
          },
          COMPANY_ID,
        ),
      ).resolves.toBeDefined();
    });

    it("deve recusar contato principal na lista quando há telefone principal", async () => {
      await expect(
        peopleService.create(
          {
            ...dto,
            phone: "31999999999",
            contacts: [
              { type: "MAIN", phone: "3133334444", isPrincipal: true },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.people.create).not.toHaveBeenCalled();
    });

    it("deve recusar mais de um contato principal ou mais de um endereço principal", async () => {
      await expect(
        peopleService.create(
          {
            ...dto,
            contacts: [
              { type: "MAIN", phone: "31999999999", isPrincipal: true },
              { type: "MESSAGE", phone: "3133334444", isPrincipal: true },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toThrow("Informe no máximo um contato principal");

      await expect(
        peopleService.create(
          {
            ...dto,
            addresses: [
              { ...address, isPrincipal: true },
              { ...address, number: "200", isPrincipal: true },
            ],
          },
          COMPANY_ID,
        ),
      ).rejects.toThrow("Informe no máximo um endereço principal");
      expect(prismaMock.people.create).not.toHaveBeenCalled();
    });

    it("deve responder 404 para cidade inexistente, sem criar a pessoa", async () => {
      cityServiceMock.findOne.mockRejectedValueOnce(
        new NotFoundException("Cidade não encontrada"),
      );

      await expect(
        peopleService.create({ ...dto, addresses: [address] }, COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.people.create).not.toHaveBeenCalled();
    });

    it("deve validar cada cidade distinta uma única vez", async () => {
      await peopleService.create(
        {
          ...dto,
          addresses: [
            address,
            { ...address, number: "200" },
            { ...address, number: "300", cityId: "city-2" },
          ],
        },
        COMPANY_ID,
      );

      expect(cityServiceMock.findOne).toHaveBeenCalledTimes(2);
      expect(cityServiceMock.findOne).toHaveBeenCalledWith("city-1");
      expect(cityServiceMock.findOne).toHaveBeenCalledWith("city-2");
    });

    it("deve manter o 409 de CPF repetido no cadastro completo", async () => {
      prismaMock.people.create.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
        }),
      );

      await expect(
        peopleService.create({ ...dto, phone: "31999999999" }, COMPANY_ID),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("findAll", () => {
    it.each([
      [true, null],
      [false, { not: null }],
    ])(
      "com isActive=%s filtra deletedAt por %j",
      async (isActive, deletedAt) => {
        prismaMock.people.findMany.mockResolvedValue([]);
        prismaMock.people.count.mockResolvedValue(0);

        await peopleService.findAll(
          { page: 1, limit: 10, isActive },
          COMPANY_ID,
        );

        const [{ where }] = prismaMock.people.count.mock.calls[0] as [
          { where: { companyId: string; deletedAt: unknown } },
        ];
        expect(where.companyId).toBe(COMPANY_ID);
        expect(where.deletedAt).toEqual(deletedAt);
      },
    );

    const orderOfFindMany = () =>
      (prismaMock.people.findMany.mock.calls[0] as [{ orderBy: unknown }])[0]
        .orderBy;

    it("deve ordenar pelo nome (sem acentos), A→Z, por padrão", async () => {
      prismaMock.people.findMany.mockResolvedValue([]);
      prismaMock.people.count.mockResolvedValue(0);

      await peopleService.findAll({ page: 1, limit: 10 }, COMPANY_ID);

      expect(orderOfFindMany()).toEqual([
        { normalizedName: "asc" },
        { id: "asc" },
      ]);
    });

    it("deve ordenar pela coluna pedida, com os vazios no fim", async () => {
      prismaMock.people.findMany.mockResolvedValue([]);
      prismaMock.people.count.mockResolvedValue(0);

      await peopleService.findAll(
        { page: 1, limit: 10, sortBy: "birthDate", sortDir: "desc" },
        COMPANY_ID,
      );

      expect(orderOfFindMany()).toEqual([
        { birthDate: { sort: "desc", nulls: "last" } },
        { id: "desc" },
      ]);
    });

    it("deve ordenar pelo status com os ativos primeiro e desempatar pelo nome", async () => {
      prismaMock.people.findMany.mockResolvedValue([]);
      prismaMock.people.count.mockResolvedValue(0);

      await peopleService.findAll(
        { page: 1, limit: 10, sortBy: "status" },
        COMPANY_ID,
      );

      expect(orderOfFindMany()).toEqual([
        { deletedAt: { sort: "asc", nulls: "first" } },
        { normalizedName: "asc" },
        { id: "asc" },
      ]);
    });

    it("deve combinar o escopo da empresa com os filtros", async () => {
      prismaMock.people.findMany.mockResolvedValue([
        { ...people, contacts: [principalContact], ...noLinks },
      ]);
      prismaMock.people.count.mockResolvedValue(1);

      const result = await peopleService.findAll(
        {
          page: 1,
          limit: 10,
          name: "MÁR",
          document: "52998224725",
          type: "CLIENT",
        },
        COMPANY_ID,
      );

      expect(prismaMock.people.count).toHaveBeenCalledWith({
        where: {
          companyId: COMPANY_ID,
          normalizedName: { contains: "mar" },
          document: "52998224725",
          type: "CLIENT",
        },
      });
      expect(result).toEqual({
        items: [{ ...people, principalContact, deletable: false }],
        total: 1,
        page: 1,
        limit: 10,
      });
    });

    it("deve trazer só o contato principal não excluído de cada pessoa", async () => {
      prismaMock.people.findMany.mockResolvedValue([
        { ...people, contacts: [], ...noLinks },
      ]);
      prismaMock.people.count.mockResolvedValue(1);

      const result = await peopleService.findAll(
        { page: 1, limit: 10 },
        COMPANY_ID,
      );

      expect(prismaMock.people.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: {
            contacts: expect.objectContaining({
              where: { isPrincipal: true, deletedAt: null },
              take: 1,
            }) as unknown,
            // Categoria principal, para a coluna da listagem de fornecedores.
            expenseCategory: { select: { id: true, name: true } },
            _count: expect.anything() as unknown,
          },
        }),
      );
      expect(result.items).toEqual([
        { ...people, principalContact: null, deletable: false },
      ]);
    });

    it("deve listar ativas e inativas: não filtra por deletedAt", async () => {
      prismaMock.people.findMany.mockResolvedValue([
        { ...people, contacts: [], ...noLinks },
        {
          ...people,
          id: "2",
          deletedAt: new Date("2026-10-01"),
          contacts: [],
          ...noLinks,
        },
      ]);
      prismaMock.people.count.mockResolvedValue(2);

      const result = await peopleService.findAll(
        { page: 1, limit: 10 },
        COMPANY_ID,
      );

      const { where } = prismaMock.people.findMany.mock.calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(where).not.toHaveProperty("deletedAt");
      expect(result.items.map((item) => item.deletedAt !== null)).toEqual([
        false,
        true,
      ]);
    });

    it("não deve filtrar por nome quando ele não é informado", async () => {
      prismaMock.people.findMany.mockResolvedValue([]);
      prismaMock.people.count.mockResolvedValue(0);

      await peopleService.findAll({ page: 1, limit: 10 }, COMPANY_ID);

      expect(prismaMock.people.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          normalizedName: undefined,
        }) as unknown,
      });
    });
  });

  describe("findDetail", () => {
    it("deve devolver a pessoa com contato e endereço principais", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        contacts: [principalContact],
        addresses: [principalAddress],
        ...noLinks,
      });

      await expect(peopleService.findDetail("1", COMPANY_ID)).resolves.toEqual({
        ...people,
        principalContact,
        principalAddress,
        deletable: false,
      });
      expect(prismaMock.people.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          // Sem filtro de deletedAt: a consulta também traz a pessoa inativa.
          where: { id: "1", companyId: COMPANY_ID },
        }),
      );
    });

    it("deve devolver a pessoa inativa (só leitura), com o deletedAt", async () => {
      const deletedAt = new Date("2026-10-01T12:00:00.000Z");
      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        deletedAt,
        contacts: [],
        addresses: [],
        ...noLinks,
      });

      // Cliente inativo e sem vínculos: pode ser excluído de vez.
      await expect(
        peopleService.findDetail("1", COMPANY_ID),
      ).resolves.toMatchObject({ deletedAt, deletable: true });
    });

    it("deve devolver null quando não há principais marcados", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        contacts: [],
        addresses: [],
        ...noLinks,
      });

      await expect(peopleService.findDetail("1", COMPANY_ID)).resolves.toEqual({
        ...people,
        principalContact: null,
        principalAddress: null,
        deletable: false,
      });
    });

    it("deve lançar NotFoundException para pessoa fora da empresa", async () => {
      prismaMock.people.findFirst.mockResolvedValue(null);

      await expect(
        peopleService.findDetail("1", COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("findOne", () => {
    it("deve restringir a busca à empresa do usuário", async () => {
      prismaMock.people.findFirst.mockResolvedValue(null);

      await expect(
        peopleService.findOne("1", COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.people.findFirst).toHaveBeenCalledWith({
        where: { id: "1", companyId: COMPANY_ID, deletedAt: null },
        omit: {
          normalizedName: true,
          signatureImage: true,
          signatureStyle: true,
        },
      });
    });
  });

  describe("fornecedor: CNPJ e categoria principal", () => {
    const cnpj = "11222333000181";

    it("CNPJ só no fornecedor", async () => {
      await expect(
        peopleService.create(
          { ...dto, type: "CLIENT", document: cnpj } as never,
          COMPANY_ID,
        ),
      ).rejects.toThrow("CNPJ só no cadastro de fornecedor");
    });

    it("categoria só no fornecedor e precisa estar ativa na empresa", async () => {
      await expect(
        peopleService.create(
          { ...dto, type: "CLIENT", expenseCategoryId: "cat-1" } as never,
          COMPANY_ID,
        ),
      ).rejects.toThrow("Categoria principal só no cadastro de fornecedor");

      prismaMock.expenseCategory.findFirst.mockResolvedValue(null);
      await expect(
        peopleService.create(
          {
            ...dto,
            type: "SUPPLIER",
            document: cnpj,
            expenseCategoryId: "cat-x",
          } as never,
          COMPANY_ID,
        ),
      ).rejects.toThrow("Escolha uma categoria de despesa ativa");
    });
  });

  describe("update", () => {
    it("religar a comissão do profissional grava a data; cliente recusa", async () => {
      const professional = {
        ...people,
        type: "PROFESSIONAL",
        receivesCommission: false,
      };
      prismaMock.people.findFirst.mockResolvedValue(professional);
      prismaMock.people.update.mockResolvedValue(professional);

      await peopleService.update("1", { receivesCommission: true }, COMPANY_ID);
      expect(prismaMock.people.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            receivesCommission: true,
            commissionSince: anyDate,
            updatedAt: anyDate,
          },
        }),
      );

      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        type: "CLIENT",
      });
      await expect(
        peopleService.update("1", { receivesCommission: false }, COMPANY_ID),
      ).rejects.toThrow("Só o profissional recebe comissão");
    });

    it("deve atualizar registrando o updatedAt", async () => {
      prismaMock.people.findFirst.mockResolvedValue(people);
      prismaMock.people.update.mockResolvedValue(people);

      await peopleService.update("1", { name: "Maria Conceição" }, COMPANY_ID);

      expect(prismaMock.people.update).toHaveBeenCalledWith({
        where: { id: "1" },
        data: {
          name: "Maria Conceição",
          normalizedName: "maria conceicao",
          updatedAt: anyDate,
        },
        omit: {
          normalizedName: true,
          signatureImage: true,
          signatureStyle: true,
        },
      });
    });

    it("deve limpar o registro profissional quando recebe null", async () => {
      prismaMock.people.findFirst.mockResolvedValue(people);

      await peopleService.update(
        "1",
        { professionalRegistration: null },
        COMPANY_ID,
      );

      expect(prismaMock.people.update).toHaveBeenCalledWith({
        where: { id: "1" },
        data: { professionalRegistration: null, updatedAt: anyDate },
        omit: {
          normalizedName: true,
          signatureImage: true,
          signatureStyle: true,
        },
      });
    });

    it("não deve mexer no nome normalizado quando o nome não muda", async () => {
      prismaMock.people.findFirst.mockResolvedValue(people);

      await peopleService.update("1", { profession: "Médica" }, COMPANY_ID);

      expect(prismaMock.people.update).toHaveBeenCalledWith({
        where: { id: "1" },
        data: { profession: "Médica", updatedAt: anyDate },
        omit: {
          normalizedName: true,
          signatureImage: true,
          signatureStyle: true,
        },
      });
    });

    it("não deve atualizar pessoa de outra empresa", async () => {
      prismaMock.people.findFirst.mockResolvedValue(null);

      await expect(
        peopleService.update("1", { name: "X" }, COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.people.update).not.toHaveBeenCalled();
    });
  });

  describe("restore", () => {
    const inactive = { deletedAt: new Date("2026-10-01") };

    it("deve reativar a pessoa excluída limpando o deletedAt", async () => {
      prismaMock.people.findFirst.mockResolvedValue(inactive);
      prismaMock.people.update.mockResolvedValue({
        ...people,
        deletedAt: null,
      });

      await expect(peopleService.restore("1", COMPANY_ID)).resolves.toEqual({
        ...people,
        deletedAt: null,
      });
      expect(prismaMock.people.findFirst).toHaveBeenCalledWith({
        where: { id: "1", companyId: COMPANY_ID },
        select: { deletedAt: true, type: true },
      });
      expect(prismaMock.people.update).toHaveBeenCalledWith({
        where: { id: "1" },
        data: { deletedAt: null, updatedAt: anyDate },
        omit: {
          normalizedName: true,
          signatureImage: true,
          signatureStyle: true,
        },
      });
    });

    it("deve responder 404 para pessoa inexistente ou de outra empresa", async () => {
      prismaMock.people.findFirst.mockResolvedValue(null);

      await expect(
        peopleService.restore("1", COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.people.update).not.toHaveBeenCalled();
    });

    it("deve responder 409 quando a pessoa já está ativa", async () => {
      prismaMock.people.findFirst.mockResolvedValue({ deletedAt: null });

      await expect(peopleService.restore("1", COMPANY_ID)).rejects.toThrow(
        "A pessoa já está ativa",
      );
      expect(prismaMock.people.update).not.toHaveBeenCalled();
    });

    it("deve responder 409 quando o CPF já está em uso por outra pessoa ativa", async () => {
      prismaMock.people.findFirst.mockResolvedValue(inactive);
      prismaMock.people.update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "test",
        }),
      );

      await expect(peopleService.restore("1", COMPANY_ID)).rejects.toThrow(
        "Não é possível reativar: o CPF já está em uso por outra pessoa ativa",
      );
    });

    it("deve propagar outros erros sem mascará-los como conflito", async () => {
      prismaMock.people.findFirst.mockResolvedValue(inactive);
      prismaMock.people.update.mockRejectedValueOnce(new Error("conexão"));

      await expect(peopleService.restore("1", COMPANY_ID)).rejects.toThrow(
        "conexão",
      );
    });
  });

  describe("remove", () => {
    it("deve excluir logicamente a pessoa", async () => {
      prismaMock.people.findFirst.mockResolvedValue(people);

      await peopleService.remove("1", COMPANY_ID);

      expect(prismaMock.people.update).toHaveBeenCalledWith({
        where: { id: "1" },
        data: { deletedAt: anyDate, updatedAt: anyDate },
      });
    });
  });

  describe("deletable (listagem)", () => {
    const inactive = new Date("2026-10-01");
    const list = async (row: Record<string, unknown>) => {
      prismaMock.people.findMany.mockResolvedValue([
        { ...people, contacts: [], ...noLinks, ...row },
      ]);
      prismaMock.people.count.mockResolvedValue(1);
      const result = await peopleService.findAll(
        { page: 1, limit: 10 },
        COMPANY_ID,
      );
      return result.items[0].deletable;
    };

    it("só o cliente inativo e sem nenhum vínculo", async () => {
      await expect(list({ deletedAt: inactive })).resolves.toBe(true);
      // Ativo: precisa ser inativado antes.
      await expect(list({})).resolves.toBe(false);
      // Outro tipo de pessoa não é excluído de vez.
      await expect(
        list({ deletedAt: inactive, type: "PROFESSIONAL" }),
      ).resolves.toBe(false);
    });

    it.each([
      "appointmentsAsClient",
      "recurringAsClient",
      "clientPlans",
      "productSales",
      "clubSubscriptions",
      "anamnesesAsClient",
    ])("com %s não pode ser excluído", async (link) => {
      await expect(
        list({
          deletedAt: inactive,
          _count: { ...noLinks._count, [link]: 1 },
        }),
      ).resolves.toBe(false);
    });
  });

  describe("purge (exclusão definitiva do cliente)", () => {
    // A transação com callback recebe o próprio prismaMock.
    const tx = prismaMock;

    beforeEach(() => {
      tx.people.findUniqueOrThrow.mockResolvedValue(noLinks);
    });

    it("deve excluir o cliente inativo sem vínculos, com contatos, endereços, links e a foto", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        deletedAt: new Date("2026-10-01"),
        photoUrl: "/uploads/people/foto.jpg",
      });

      await peopleService.purge("1", COMPANY_ID);

      expect(prismaMock.people.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "1", companyId: COMPANY_ID, type: "CLIENT" },
        }),
      );
      expect(tx.contact.deleteMany).toHaveBeenCalledWith({
        where: { peopleId: "1" },
      });
      expect(tx.address.deleteMany).toHaveBeenCalledWith({
        where: { peopleId: "1" },
      });
      expect(tx.portalAccessLink.deleteMany).toHaveBeenCalledWith({
        where: { peopleId: "1" },
      });
      expect(tx.people.delete).toHaveBeenCalledWith({ where: { id: "1" } });
      expect(storageMock.remove).toHaveBeenCalledWith(
        "/uploads/people/foto.jpg",
      );
    });

    it("deve lançar NotFoundException para quem não é cliente da empresa", async () => {
      prismaMock.people.findFirst.mockResolvedValue(null);

      await expect(peopleService.purge("1", COMPANY_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(tx.people.delete).not.toHaveBeenCalled();
    });

    it("deve pedir a inativação antes (409)", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        deletedAt: null,
        photoUrl: null,
      });

      await expect(peopleService.purge("1", COMPANY_ID)).rejects.toThrow(
        "Inative o cliente antes de excluí-lo",
      );
      expect(tx.people.delete).not.toHaveBeenCalled();
    });

    it("deve recusar o cliente com vínculos (409), sem apagar nada", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        deletedAt: new Date("2026-10-01"),
        photoUrl: "/uploads/people/foto.jpg",
      });
      tx.people.findUniqueOrThrow.mockResolvedValue({
        _count: { ...noLinks._count, appointmentsAsClient: 2 },
      });

      await expect(peopleService.purge("1", COMPANY_ID)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(tx.contact.deleteMany).not.toHaveBeenCalled();
      expect(tx.people.delete).not.toHaveBeenCalled();
      expect(storageMock.remove).not.toHaveBeenCalled();
    });

    it("deve transformar a chave estrangeira violada em 409", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        deletedAt: new Date("2026-10-01"),
        photoUrl: null,
      });
      tx.people.delete.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Foreign key failed", {
          code: "P2003",
          clientVersion: "test",
        }),
      );

      await expect(peopleService.purge("1", COMPANY_ID)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe("foto", () => {
    // Assinaturas mínimas de cada formato (os primeiros bytes do arquivo).
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const gif = Buffer.from("GIF89a");

    beforeEach(() => {
      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        photoUrl: null,
      });
      storageMock.save.mockResolvedValue("/uploads/people/new.jpg");
      prismaMock.people.update.mockResolvedValue({
        ...people,
        photoUrl: "/uploads/people/new.jpg",
      });
    });

    it("deve gravar a foto JPEG e preencher o photoUrl", async () => {
      const result = await peopleService.updatePhoto("1", jpeg, COMPANY_ID);

      expect(storageMock.save).toHaveBeenCalledWith("people", jpeg, "jpg");
      expect(prismaMock.people.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "1" },
          data: { photoUrl: "/uploads/people/new.jpg", updatedAt: anyDate },
        }),
      );
      expect(result.photoUrl).toBe("/uploads/people/new.jpg");
      expect(storageMock.remove).not.toHaveBeenCalled();
    });

    it("deve aceitar PNG com a extensão correta", async () => {
      await peopleService.updatePhoto("1", png, COMPANY_ID);

      expect(storageMock.save).toHaveBeenCalledWith("people", png, "png");
    });

    it("deve recusar formato que não é JPEG nem PNG, sem gravar nada", async () => {
      await expect(
        peopleService.updatePhoto("1", gif, COMPANY_ID),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(storageMock.save).not.toHaveBeenCalled();
      expect(prismaMock.people.update).not.toHaveBeenCalled();
    });

    it("deve apagar a foto anterior só depois de gravar a nova", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        photoUrl: "/uploads/people/old.jpg",
      });

      await peopleService.updatePhoto("1", jpeg, COMPANY_ID);

      expect(storageMock.remove).toHaveBeenCalledWith(
        "/uploads/people/old.jpg",
      );
      expect(prismaMock.people.update.mock.invocationCallOrder[0]).toBeLessThan(
        storageMock.remove.mock.invocationCallOrder[0],
      );
    });

    it("deve recusar foto de pessoa de outra empresa", async () => {
      prismaMock.people.findFirst.mockResolvedValue(null);

      await expect(
        peopleService.updatePhoto("1", jpeg, COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(storageMock.save).not.toHaveBeenCalled();
    });

    it("deve remover a foto: limpa o photoUrl e apaga o arquivo", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        photoUrl: "/uploads/people/old.jpg",
      });

      await peopleService.removePhoto("1", COMPANY_ID);

      expect(prismaMock.people.update).toHaveBeenCalledWith({
        where: { id: "1" },
        data: { photoUrl: null, updatedAt: anyDate },
      });
      expect(storageMock.remove).toHaveBeenCalledWith(
        "/uploads/people/old.jpg",
      );
    });

    it("não deve fazer nada ao remover quando a pessoa não tem foto", async () => {
      await peopleService.removePhoto("1", COMPANY_ID);

      expect(prismaMock.people.update).not.toHaveBeenCalled();
      expect(storageMock.remove).not.toHaveBeenCalled();
    });
  });

  describe("limite de profissionais do plano", () => {
    const professional = { ...dto, type: "PROFESSIONAL" as const };

    it("criar profissional confere o limite na mesma transação e grava por ela", async () => {
      prismaMock.people.create.mockResolvedValue({
        ...people,
        type: "PROFESSIONAL",
      });

      await peopleService.create(professional, COMPANY_ID);

      expect(planLimitMock.assertWithinLimit).toHaveBeenCalledWith(
        "professionals",
        COMPANY_ID,
        prismaMock,
      );
      expect(prismaMock.people.create).toHaveBeenCalled();
    });

    it("limite atingido: nada é gravado", async () => {
      planLimitMock.assertWithinLimit.mockRejectedValueOnce(
        new Error("limite"),
      );

      await expect(
        peopleService.create(professional, COMPANY_ID),
      ).rejects.toThrow("limite");
      expect(prismaMock.people.create).not.toHaveBeenCalled();
    });

    it("criar cliente ou funcionário não confere o limite", async () => {
      prismaMock.people.create.mockResolvedValue(people);

      await peopleService.create(dto, COMPANY_ID);
      await peopleService.create({ ...dto, type: "EMPLOYEE" }, COMPANY_ID);

      expect(planLimitMock.assertWithinLimit).not.toHaveBeenCalled();
    });

    it("reativar um profissional confere o limite; reativar um cliente, não", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        deletedAt: new Date(),
        type: "PROFESSIONAL",
      });
      prismaMock.people.update.mockResolvedValue(people);
      await peopleService.restore("1", COMPANY_ID);
      expect(planLimitMock.assertWithinLimit).toHaveBeenCalledTimes(1);

      prismaMock.people.findFirst.mockResolvedValue({
        deletedAt: new Date(),
        type: "CLIENT",
      });
      await peopleService.restore("1", COMPANY_ID);
      expect(planLimitMock.assertWithinLimit).toHaveBeenCalledTimes(1);
    });

    it("trocar o tipo para profissional confere o limite; manter o tipo, não", async () => {
      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        type: "CLIENT",
      });
      prismaMock.people.update.mockResolvedValue(people);

      await peopleService.update("1", { type: "PROFESSIONAL" }, COMPANY_ID);
      expect(planLimitMock.assertWithinLimit).toHaveBeenCalledTimes(1);

      prismaMock.people.findFirst.mockResolvedValue({
        ...people,
        type: "PROFESSIONAL",
      });
      await peopleService.update(
        "1",
        { type: "PROFESSIONAL", name: "Ana" },
        COMPANY_ID,
      );
      await peopleService.update("1", { name: "Ana" }, COMPANY_ID);
      expect(planLimitMock.assertWithinLimit).toHaveBeenCalledTimes(1);
    });
  });
});
