import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminUser,
  COMPANY_ID,
} from "../../../test/fixtures/authenticated-users";
import { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { CreateTermTemplateDto } from "./dto/create-term-template.dto";
import { TermTemplateService } from "./term-template.service";

const anyDate: unknown = expect.any(Date);

// Texto com um campo (`cidade`) e uma variável conhecida.
const body = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Eu, " },
        {
          type: "placeholder",
          attrs: { source: "variable", key: "client.name" },
        },
        { type: "text", text: " moro em " },
        { type: "placeholder", attrs: { source: "field", key: "cidade" } },
      ],
    },
  ],
};

describe("TermTemplateService", () => {
  let service: TermTemplateService;
  const prismaMock = {
    $transaction: vi.fn(
      (operations: Promise<unknown>[] | ((tx: unknown) => unknown)) =>
        typeof operations === "function"
          ? operations(prismaMock)
          : Promise.all(operations),
    ),
    termTemplate: {
      create: vi.fn(),
      update: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
  };
  const auditMock = { record: vi.fn() };

  const dto: CreateTermTemplateDto = {
    name: "Termo de imagem",
    title: "Termo de uso de imagem",
    body,
    fields: [{ key: "cidade", label: "Cidade", type: "TEXT", required: true }],
    checkItems: [{ key: "aceite", label: "Li e concordo" }],
  };
  const stored = {
    id: "template-1",
    companyId: COMPANY_ID,
    name: "Termo de imagem",
    description: null,
    isActive: true,
    versions: [{ id: "version-1", version: 1, title: "Termo" }],
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TermTemplateService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AuditService, useValue: auditMock },
      ],
    }).compile();

    service = module.get(TermTemplateService);
  });

  describe("create", () => {
    it("grava a versão 1 com título, texto, campos e itens, nome normalizado, e audita na transação", async () => {
      prismaMock.termTemplate.create.mockResolvedValue(stored);

      const result = await service.create(dto, adminUser, "10.0.0.1");

      const args = prismaMock.termTemplate.create.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(args.data).toEqual({
        name: "Termo de imagem",
        normalizedName: "termo de imagem",
        companyId: COMPANY_ID,
        versions: {
          create: {
            version: 1,
            createdById: adminUser.id,
            title: "Termo de uso de imagem",
            subtitle: undefined,
            body,
            fields: dto.fields,
            checkItems: dto.checkItems,
          },
        },
      });
      expect(auditMock.record).toHaveBeenCalledWith(
        {
          companyId: COMPANY_ID,
          userId: adminUser.id,
          action: "TERM_TEMPLATE_CREATED",
          entityType: "TERM_TEMPLATE",
          entityId: "template-1",
          ip: "10.0.0.1",
        },
        prismaMock,
      );
      expect(result.currentVersion).toEqual(stored.versions[0]);
      expect(result).not.toHaveProperty("versions");
    });

    it("recusa texto inválido (400) sem tocar no banco", async () => {
      await expect(
        service.create({ ...dto, body: { type: "x" } }, adminUser),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.termTemplate.create).not.toHaveBeenCalled();
    });

    it("recusa campo que não aparece no texto (400)", async () => {
      await expect(
        service.create(
          {
            ...dto,
            fields: [
              ...dto.fields,
              { key: "extra", label: "Extra", type: "DATE", required: false },
            ],
          },
          adminUser,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.termTemplate.create).not.toHaveBeenCalled();
    });

    it("recusa chaves repetidas nos itens de marcar (400) sem gravar", async () => {
      await expect(
        service.create(
          {
            ...dto,
            checkItems: [
              { key: "aceite", label: "Li" },
              { key: "aceite", label: "Concordo" },
            ],
          },
          adminUser,
        ),
      ).rejects.toThrow(
        new BadRequestException(
          "O texto do documento está em um formato inválido",
        ),
      );
      expect(prismaMock.termTemplate.create).not.toHaveBeenCalled();
    });

    it("converte nome duplicado em 409", async () => {
      prismaMock.termTemplate.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("duplicado", {
          code: "P2002",
          clientVersion: "test",
        }),
      );

      await expect(service.create(dto, adminUser)).rejects.toThrow(
        new ConflictException("Já existe um modelo com este nome na empresa"),
      );
    });
  });

  describe("consulta", () => {
    it("lista só a empresa do usuário, com busca sem acento, devolvendo a versão vigente", async () => {
      prismaMock.termTemplate.findMany.mockResolvedValue([stored]);
      prismaMock.termTemplate.count.mockResolvedValue(1);

      const result = await service.findAll(
        { page: 1, limit: 10, name: "IMÁGEM", isActive: true },
        adminUser,
      );

      expect(prismaMock.termTemplate.count).toHaveBeenCalledWith({
        where: {
          companyId: COMPANY_ID,
          isActive: true,
          normalizedName: { contains: "imagem" },
        },
      });
      expect(result.items[0].currentVersion).toEqual(stored.versions[0]);
    });

    it("modelo de outra empresa ou inexistente é 404", async () => {
      prismaMock.termTemplate.findFirst.mockResolvedValue(null);

      await expect(service.findOne("template-9", adminUser)).rejects.toThrow(
        new NotFoundException("Modelo de documento não encontrado"),
      );
      expect(prismaMock.termTemplate.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "template-9", companyId: COMPANY_ID },
        }),
      );
    });
  });

  describe("update", () => {
    beforeEach(() => {
      prismaMock.termTemplate.findFirst.mockResolvedValue({
        ...stored,
        versions: [{ id: "version-3", version: 3 }],
      });
      prismaMock.termTemplate.update.mockResolvedValue(stored);
    });

    it("com o conteúdo completo, cria a versão seguinte (vigente + 1) e audita", async () => {
      await service.update(
        "template-1",
        {
          title: dto.title,
          body: dto.body,
          fields: dto.fields,
          checkItems: dto.checkItems,
        },
        adminUser,
        "10.0.0.1",
      );

      const args = prismaMock.termTemplate.update.mock.calls[0][0] as {
        data: { versions: { create: Record<string, unknown> } };
      };
      expect(args.data.versions.create).toMatchObject({
        version: 4,
        createdById: adminUser.id,
        title: dto.title,
        body,
      });
      expect(auditMock.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "TERM_TEMPLATE_UPDATED",
          entityId: "template-1",
        }),
        prismaMock,
      );
    });

    it("com descrição nula, repassa null ao banco para limpá-la", async () => {
      await service.update(
        "template-1",
        { description: null } as never,
        adminUser,
      );

      const args = prismaMock.termTemplate.update.mock.calls[0][0] as {
        data: Record<string, unknown>;
      };
      expect(args.data.description).toBeNull();
    });

    it("só com nome e isActive não cria versão e mantém a busca em sincronia", async () => {
      prismaMock.termTemplate.findFirst
        .mockResolvedValueOnce(stored)
        .mockResolvedValueOnce(null);

      await service.update(
        "template-1",
        { name: "Termo Novo", isActive: false },
        adminUser,
      );

      expect(prismaMock.termTemplate.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "template-1" },
          data: {
            name: "Termo Novo",
            isActive: false,
            normalizedName: "termo novo",
            updatedAt: anyDate,
          },
        }),
      );
    });

    it("recusa parte do conteúdo (só o título) com 400, sem gravar", async () => {
      await expect(
        service.update("template-1", { title: "Novo" }, adminUser),
      ).rejects.toThrow(
        new BadRequestException(
          "O conteúdo do documento é enviado completo (título, texto, campos e itens)",
        ),
      );
      expect(prismaMock.termTemplate.update).not.toHaveBeenCalled();
    });

    it("recusa renomear para o nome de outro modelo (409)", async () => {
      prismaMock.termTemplate.findFirst
        .mockResolvedValueOnce(stored)
        .mockResolvedValueOnce({ id: "template-2" });

      await expect(
        service.update("template-1", { name: "Outro" }, adminUser),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prismaMock.termTemplate.update).not.toHaveBeenCalled();
    });
  });
});
