import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { LocalFileStorage } from "../../common/storage/local-file-storage.service";
import {
  adminUser,
  COMPANY_ID,
  OTHER_COMPANY_ID,
  PLATFORM_COMPANY_ID,
  superAdminUser,
} from "../../../test/fixtures/authenticated-users";
import { PLAN_LIMITS } from "../company-access/plan-templates";

// A empresa nasce com as categorias de despesa iniciais (nome e nome normalizado).
const defaultCategories = [
  ["Aluguel", "aluguel"],
  ["Energia", "energia"],
  ["Água", "agua"],
  ["Internet e telefone", "internet e telefone"],
  ["Produtos", "produtos"],
  ["Comissões", "comissoes"],
  ["Salários", "salarios"],
  ["Impostos", "impostos"],
  ["Outros", "outros"],
].map(([name, normalizedName]) => ({ name, normalizedName }));
import { CityService } from "../city/city.service";
import { CompanyService } from "./company.service";
import { CreateCompanyDto } from "./dto/create-company.dto";

const anyDate: unknown = expect.any(Date);
const anyArray: unknown = expect.any(Array);

const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
  });

describe("CompanyService", () => {
  let companyService: CompanyService;
  const prismaMock = {
    $transaction: vi.fn((operations: Promise<unknown>[]) =>
      Promise.all(operations),
    ),
    companySubscription: { updateMany: vi.fn() },
    company: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    address: { update: vi.fn(), create: vi.fn() },
  };
  const cityMock = { findOne: vi.fn() };

  const storageMock = { save: vi.fn(), remove: vi.fn() };

  const dto: CreateCompanyDto = {
    corporateReason: "Orari LTDA",
    document: "11222333000181",
    foundationDate: new Date("2020-01-15"),
    subdomain: "orari",
    segment: "BARBER",
  };
  const company = { id: COMPANY_ID, ...dto, isActive: true };
  // O banco devolve a empresa com o endereço principal (lista de 0 ou 1).
  const principalRow = {
    id: "addr-1",
    type: "MAIN",
    cep: "50030230",
    street: "Rua da Aurora",
    neighborhood: null,
    number: "100",
    complement: null,
    city: { id: "city-1", name: "Recife", state: { acronym: "PE" } },
  };
  const withAddresses = (addresses: unknown[]) => ({ ...company, addresses });
  const newAddress = {
    cep: "01310100",
    street: "Av. Paulista",
    number: "1000",
    neighborhood: "Bela Vista",
    complement: "Sala 3",
    cityId: "city-2",
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CompanyService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: LocalFileStorage, useValue: storageMock },
        { provide: CityService, useValue: cityMock },
      ],
    }).compile();

    companyService = module.get<CompanyService>(CompanyService);
  });

  describe("create", () => {
    it("deve criar a empresa", async () => {
      prismaMock.company.create.mockResolvedValue(company);

      await expect(companyService.create(dto)).resolves.toEqual(company);
      expect(prismaMock.company.create).toHaveBeenCalledWith({
        data: {
          ...dto,
          featureAccess: { create: anyArray },
          limit: { create: PLAN_LIMITS.PLUS },
          expenseCategories: { create: defaultCategories },
        },
      });
    });

    it("Barber nasce com os acessos dele: sem fichas e turmas", async () => {
      prismaMock.company.create.mockResolvedValue(company);

      await companyService.create(dto);

      const [{ data }] = prismaMock.company.create.mock.calls[0] as [
        { data: { featureAccess: { create: { feature: string }[] } } },
      ];
      const { featureAccess } = data;
      const features = featureAccess.create.map((row) => row.feature);
      expect(features).toContain("appointments");
      for (const off of [
        "anamnesis",
        "anamnesis-templates",
        "anamnesis-audit",
        "class-groups",
      ]) {
        expect(features).not.toContain(off);
      }
    });

    it("deve criar a empresa de quem usa CPF, sem data de fundação", async () => {
      const personal: CreateCompanyDto = {
        corporateReason: "Maria Silva",
        document: "52998224725",
        subdomain: "maria",
        segment: "BARBER",
      };
      prismaMock.company.create.mockResolvedValue({
        id: COMPANY_ID,
        ...personal,
      });

      await companyService.create(personal);

      expect(prismaMock.company.create).toHaveBeenCalledWith({
        data: {
          ...personal,
          featureAccess: { create: anyArray },
          limit: { create: PLAN_LIMITS.PLUS },
          expenseCategories: { create: defaultCategories },
        },
      });
    });

    it("deve lançar ConflictException quando documento ou subdomínio já existem", async () => {
      prismaMock.company.create.mockRejectedValueOnce(uniqueViolation());

      await expect(companyService.create(dto)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it("deve propagar erros que não são de unicidade", async () => {
      const error = new Error("falha de conexão");
      prismaMock.company.create.mockRejectedValueOnce(error);

      await expect(companyService.create(dto)).rejects.toBe(error);
    });
  });

  describe("findAll", () => {
    beforeEach(() => {
      prismaMock.company.findMany.mockResolvedValue([company]);
      prismaMock.company.count.mockResolvedValue(1);
    });

    it("SUPER_ADMIN lista todas as empresas, com filtro opcional de status", async () => {
      await companyService.findAll(
        { page: 1, limit: 10, isActive: false },
        superAdminUser,
      );

      expect(prismaMock.company.count).toHaveBeenCalledWith({
        where: { id: undefined, isActive: false },
      });
    });

    it("demais tipos listam apenas a própria empresa", async () => {
      const result = await companyService.findAll(
        { page: 1, limit: 10 },
        adminUser,
      );

      expect(prismaMock.company.count).toHaveBeenCalledWith({
        where: { id: COMPANY_ID, isActive: undefined },
      });
      expect(result).toEqual({
        items: [company],
        total: 1,
        page: 1,
        limit: 10,
      });
    });

    it("demais tipos não podem filtrar por status", async () => {
      await expect(
        companyService.findAll(
          { page: 1, limit: 10, isActive: true },
          adminUser,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prismaMock.company.findMany).not.toHaveBeenCalled();
    });
  });

  describe("findOne", () => {
    it("SUPER_ADMIN consulta qualquer empresa, inclusive inativa", async () => {
      prismaMock.company.findUnique.mockResolvedValue({
        ...withAddresses([]),
        id: OTHER_COMPANY_ID,
        isActive: false,
      });

      await expect(
        companyService.findOne(OTHER_COMPANY_ID, superAdminUser),
      ).resolves.toMatchObject({ isActive: false });
    });

    it("demais tipos recebem 404 para outra empresa, sem consultar o banco", async () => {
      await expect(
        companyService.findOne(OTHER_COMPANY_ID, adminUser),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.company.findUnique).not.toHaveBeenCalled();
    });

    it("demais tipos consultam a própria empresa", async () => {
      prismaMock.company.findUnique.mockResolvedValue(withAddresses([]));

      await expect(
        companyService.findOne(COMPANY_ID, adminUser),
      ).resolves.toEqual({ ...company, address: null });
    });

    it("devolve o endereço principal da empresa", async () => {
      prismaMock.company.findUnique.mockResolvedValue(
        withAddresses([principalRow]),
      );

      const result = await companyService.findOne(COMPANY_ID, adminUser);

      expect(result).toMatchObject({ address: principalRow });
      expect(result).not.toHaveProperty("addresses");
      expect(prismaMock.company.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: COMPANY_ID },
          include: {
            addresses: expect.objectContaining({
              where: { isPrincipal: true, deletedAt: null },
              take: 1,
            }) as unknown,
          },
        }),
      );
    });
  });

  describe("findActive", () => {
    it("deve lançar NotFoundException para empresa inexistente ou inativa", async () => {
      prismaMock.company.findFirst.mockResolvedValue(null);

      await expect(
        companyService.findActive(COMPANY_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.company.findFirst).toHaveBeenCalledWith({
        where: { id: COMPANY_ID, isActive: true },
      });
    });
  });

  describe("isActive", () => {
    it("deve retornar o status da empresa", async () => {
      prismaMock.company.findUnique.mockResolvedValue({ isActive: false });

      await expect(companyService.isActive(COMPANY_ID)).resolves.toBe(false);
    });

    it("deve tratar empresa inexistente como inativa", async () => {
      prismaMock.company.findUnique.mockResolvedValue(null);

      await expect(companyService.isActive(COMPANY_ID)).resolves.toBe(false);
    });
  });

  describe("update", () => {
    it("deve atualizar a empresa registrando o updatedAt", async () => {
      prismaMock.company.findUnique.mockResolvedValue(company);
      prismaMock.company.update.mockResolvedValue(company);

      await companyService.update(
        COMPANY_ID,
        { isActive: false },
        superAdminUser,
      );

      expect(prismaMock.company.update).toHaveBeenCalledWith({
        where: { id: COMPANY_ID },
        data: { isActive: false, updatedAt: anyDate },
      });
    });

    it("trocar o segmento leva o plano da assinatura, e só ele", async () => {
      prismaMock.company.findUnique.mockResolvedValue(company);
      prismaMock.$transaction.mockResolvedValueOnce([
        { ...company, segment: "ESSENTIAL" },
        { count: 1 },
      ]);

      await expect(
        companyService.update(
          COMPANY_ID,
          { segment: "ESSENTIAL" },
          superAdminUser,
        ),
      ).resolves.toMatchObject({ segment: "ESSENTIAL" });

      expect(prismaMock.companySubscription.updateMany).toHaveBeenCalledWith({
        where: { companyId: COMPANY_ID },
        data: { plan: "ESSENTIAL" },
      });
    });

    it("não deve permitir inativar a própria empresa", async () => {
      await expect(
        companyService.update(
          PLATFORM_COMPANY_ID,
          { isActive: false },
          superAdminUser,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prismaMock.company.update).not.toHaveBeenCalled();
    });

    it("deve permitir outras alterações na própria empresa", async () => {
      prismaMock.company.findUnique.mockResolvedValue(company);

      await companyService.update(
        PLATFORM_COMPANY_ID,
        { fantasyName: "Plataforma" },
        superAdminUser,
      );

      expect(prismaMock.company.update).toHaveBeenCalled();
    });

    it("deve lançar NotFoundException para empresa inexistente", async () => {
      prismaMock.company.findUnique.mockResolvedValue(null);

      await expect(
        companyService.update(COMPANY_ID, { fantasyName: "X" }, superAdminUser),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("deve lançar ConflictException quando o novo documento já existe", async () => {
      prismaMock.company.findUnique.mockResolvedValue(company);
      prismaMock.company.update.mockRejectedValueOnce(uniqueViolation());

      await expect(
        companyService.update(
          COMPANY_ID,
          { document: "11444777000161" },
          superAdminUser,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("a própria empresa (nome fantasia)", () => {
    beforeEach(() => {
      prismaMock.company.findUnique.mockResolvedValue({
        ...withAddresses([]),
        fantasyName: "Bem Estar",
      });
      prismaMock.company.update.mockResolvedValue(company);
    });

    it("deve alterar só o nome fantasia da empresa do token", async () => {
      await companyService.updateOwn(COMPANY_ID, { fantasyName: "Novo Nome" });

      expect(prismaMock.company.update).toHaveBeenCalledWith({
        where: { id: COMPANY_ID },
        data: { fantasyName: "Novo Nome", updatedAt: anyDate },
      });
    });

    it("null remove o nome fantasia", async () => {
      await companyService.updateOwn(COMPANY_ID, { fantasyName: null });

      expect(prismaMock.company.update).toHaveBeenCalledWith({
        where: { id: COMPANY_ID },
        data: { fantasyName: null, updatedAt: anyDate },
      });
    });

    it("sem o campo, devolve a empresa sem gravar nada", async () => {
      const result = await companyService.updateOwn(COMPANY_ID, {});

      expect(result).toMatchObject({ id: COMPANY_ID });
      expect(prismaMock.company.update).not.toHaveBeenCalled();
    });

    it("deve lançar NotFoundException quando a empresa do token não existe", async () => {
      prismaMock.company.findUnique.mockResolvedValue(null);

      await expect(
        companyService.updateOwn(COMPANY_ID, { fantasyName: "X" }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    describe("endereço", () => {
      it("sem address no corpo, não mexe em endereço", async () => {
        await companyService.updateOwn(COMPANY_ID, { fantasyName: "Novo" });

        expect(prismaMock.address.create).not.toHaveBeenCalled();
        expect(prismaMock.address.update).not.toHaveBeenCalled();
      });

      it("cria o principal (MAIN) quando a empresa ainda não tem", async () => {
        await companyService.updateOwn(COMPANY_ID, { address: newAddress });

        expect(cityMock.findOne).toHaveBeenCalledWith("city-2");
        expect(prismaMock.address.create).toHaveBeenCalledWith({
          data: {
            ...newAddress,
            type: "MAIN",
            isPrincipal: true,
            companyId: COMPANY_ID,
          },
        });
        expect(prismaMock.address.update).not.toHaveBeenCalled();
        // Só o endereço mudou: o nome fantasia não é regravado.
        expect(prismaMock.company.update).not.toHaveBeenCalled();
      });

      it("atualiza o principal existente e limpa o que não veio", async () => {
        prismaMock.company.findUnique.mockResolvedValue(
          withAddresses([principalRow]),
        );
        const { neighborhood: _n, complement: _c, ...required } = newAddress;
        void _n;
        void _c;

        await companyService.updateOwn(COMPANY_ID, { address: required });

        expect(prismaMock.address.update).toHaveBeenCalledWith({
          where: { id: "addr-1" },
          data: {
            ...required,
            neighborhood: null,
            complement: null,
            updatedAt: anyDate,
          },
        });
        expect(prismaMock.address.create).not.toHaveBeenCalled();
      });

      it("null remove (soft delete) o principal", async () => {
        prismaMock.company.findUnique.mockResolvedValue(
          withAddresses([principalRow]),
        );

        await companyService.updateOwn(COMPANY_ID, { address: null });

        expect(prismaMock.address.update).toHaveBeenCalledWith({
          where: { id: "addr-1" },
          data: { deletedAt: anyDate, updatedAt: anyDate },
        });
        expect(cityMock.findOne).not.toHaveBeenCalled();
      });

      it("null sem endereço cadastrado não faz nada", async () => {
        await companyService.updateOwn(COMPANY_ID, { address: null });

        expect(prismaMock.address.update).not.toHaveBeenCalled();
      });

      it("cidade inexistente: 404 e nada é gravado", async () => {
        cityMock.findOne.mockRejectedValueOnce(
          new NotFoundException("Cidade não encontrada"),
        );

        await expect(
          companyService.updateOwn(COMPANY_ID, {
            fantasyName: "Novo",
            address: newAddress,
          }),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(prismaMock.address.create).not.toHaveBeenCalled();
        expect(prismaMock.company.update).not.toHaveBeenCalled();
      });

      it("nome e endereço juntos: grava os dois e devolve a empresa relida", async () => {
        await companyService.updateOwn(COMPANY_ID, {
          fantasyName: "Novo",
          address: newAddress,
        });

        expect(prismaMock.address.create).toHaveBeenCalledTimes(1);
        expect(prismaMock.company.update).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("logo da própria empresa", () => {
    // Assinaturas mínimas de cada formato (os primeiros bytes do arquivo).
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const gif = Buffer.from("GIF89a");

    beforeEach(() => {
      prismaMock.company.findUnique.mockResolvedValue({
        ...company,
        logoUrl: null,
      });
      storageMock.save.mockResolvedValue("/uploads/companies/nova.jpg");
      prismaMock.company.update.mockResolvedValue({
        ...company,
        logoUrl: "/uploads/companies/nova.jpg",
      });
    });

    it("deve gravar a logo na pasta das empresas e preencher o logoUrl", async () => {
      const result = await companyService.updateLogo(COMPANY_ID, jpeg);

      expect(storageMock.save).toHaveBeenCalledWith("companies", jpeg, "jpg");
      expect(prismaMock.company.update).toHaveBeenCalledWith({
        where: { id: COMPANY_ID },
        data: { logoUrl: "/uploads/companies/nova.jpg", updatedAt: anyDate },
      });
      expect(result.logoUrl).toBe("/uploads/companies/nova.jpg");
      expect(storageMock.remove).not.toHaveBeenCalled();
    });

    it("deve aceitar PNG com a extensão correta", async () => {
      await companyService.updateLogo(COMPANY_ID, png);

      expect(storageMock.save).toHaveBeenCalledWith("companies", png, "png");
    });

    it("deve recusar formato que não é JPEG nem PNG, sem gravar nada", async () => {
      await expect(
        companyService.updateLogo(COMPANY_ID, gif),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(storageMock.save).not.toHaveBeenCalled();
      expect(prismaMock.company.update).not.toHaveBeenCalled();
    });

    it("deve apagar a logo anterior só depois de o banco apontar para a nova", async () => {
      prismaMock.company.findUnique.mockResolvedValue({
        ...company,
        logoUrl: "/uploads/companies/antiga.png",
      });

      await companyService.updateLogo(COMPANY_ID, jpeg);

      expect(storageMock.remove).toHaveBeenCalledWith(
        "/uploads/companies/antiga.png",
      );
      expect(
        prismaMock.company.update.mock.invocationCallOrder[0],
      ).toBeLessThan(storageMock.remove.mock.invocationCallOrder[0]);
    });

    it.each([
      ["URL externa", "https://example.com/logo.png"],
      ["foto de uma pessoa", "/uploads/people/foto.jpg"],
    ])(
      "não deve apagar do disco um logoUrl que é %s",
      async (_nome, logoUrl) => {
        prismaMock.company.findUnique.mockResolvedValue({
          ...company,
          logoUrl,
        });

        await companyService.updateLogo(COMPANY_ID, jpeg);
        await companyService.removeLogo(COMPANY_ID);

        expect(storageMock.remove).not.toHaveBeenCalled();
      },
    );

    it("deve remover a logo: limpa o logoUrl e apaga o arquivo", async () => {
      prismaMock.company.findUnique.mockResolvedValue({
        ...company,
        logoUrl: "/uploads/companies/antiga.png",
      });

      await companyService.removeLogo(COMPANY_ID);

      expect(prismaMock.company.update).toHaveBeenCalledWith({
        where: { id: COMPANY_ID },
        data: { logoUrl: null, updatedAt: anyDate },
      });
      expect(storageMock.remove).toHaveBeenCalledWith(
        "/uploads/companies/antiga.png",
      );
    });

    it("não deve fazer nada ao remover quando a empresa não tem logo", async () => {
      await companyService.removeLogo(COMPANY_ID);

      expect(prismaMock.company.update).not.toHaveBeenCalled();
      expect(storageMock.remove).not.toHaveBeenCalled();
    });
  });
});
