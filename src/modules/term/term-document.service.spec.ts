import { ConflictException, ForbiddenException, Logger } from "@nestjs/common";
import { NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminUser,
  COMPANY_ID,
} from "../../../test/fixtures/authenticated-users";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { AuditService } from "../audit/audit.service";
import { TermDocumentService } from "./term-document.service";
import { TermPdfService } from "./term-pdf.service";
import { TermSignService } from "./term-sign.service";

const crypto = new AnamnesisCryptoService({
  getOrThrow: () => "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
} as unknown as ConfigService);

const SENT = new Date("2026-12-10T13:00:00Z");
const PRO_SIGNED = new Date("2026-12-10T13:05:00Z");
const CLIENT_SIGNED = new Date("2026-12-11T09:00:00Z");

const frozen = {
  body: { type: "doc", content: [{ type: "paragraph" }] },
  checkItems: [{ key: "imagem", label: "Autorizo o uso das minhas imagens" }],
  fieldValues: { "TEXT:produto": "Toxina" },
  client: {
    name: "Maria Souza (no envio)",
    document: "12345678901",
    birthDate: "1990-05-17",
  },
  professional: { name: "Dra. Ana (no envio)", registration: "Coren 1" },
};

// Linha como o Prisma devolve: nomes atuais do cadastro nas relações.
const row = (over: Record<string, unknown> = {}) => ({
  id: "doc-1",
  batchId: "batch-1",
  title: "Termo de consentimento",
  subtitle: "Toxina botulínica",
  status: "AWAITING_BOTH",
  clientId: "client-1",
  professionalId: "prof-1",
  sentAt: SENT,
  pdfGeneratedAt: null,
  content: crypto.encrypt(JSON.stringify(frozen)),
  cancelReason: null,
  revokeReason: null,
  cancelledAt: null,
  revokedAt: null,
  client: { id: "client-1", name: "Maria Souza Lima" },
  professional: { id: "prof-1", name: "Ana Paula" },
  signatures: [] as unknown[],
  ...over,
});
const proSignature = {
  role: "PROFESSIONAL",
  method: "PANEL",
  style: "TYPED",
  signedAt: PRO_SIGNED,
  panelUserId: "admin-1",
  checkedItems: null,
};
const clientSignature = {
  role: "CLIENT",
  method: "IN_PERSON",
  style: "DRAWN",
  signedAt: CLIENT_SIGNED,
  panelUserId: "secretaria-1",
  checkedItems: ["imagem"],
};

describe("TermDocumentService", () => {
  let service: TermDocumentService;
  const prismaMock = {
    $transaction: vi.fn(),
    termDocument: {
      findMany: vi.fn(),
      count: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
  };
  const auditMock = { record: vi.fn() };
  const signMock = { signAsProfessional: vi.fn(), signClient: vi.fn() };
  const pdfMock = { isPdfFailed: vi.fn(), retry: vi.fn() };

  beforeEach(async () => {
    vi.resetAllMocks();
    // Transação interativa (função) ou em lote (lista de consultas).
    prismaMock.$transaction.mockImplementation((arg: unknown) =>
      typeof arg === "function"
        ? (arg as (tx: unknown) => unknown)(prismaMock)
        : Promise.all(arg as unknown[]),
    );
    prismaMock.termDocument.findFirst.mockResolvedValue(row());
    prismaMock.termDocument.updateMany.mockResolvedValue({ count: 1 });
    pdfMock.isPdfFailed.mockResolvedValue(false);
    prismaMock.user.findUnique.mockResolvedValue({ peopleId: "prof-1" });
    prismaMock.user.findMany.mockResolvedValue([
      { id: "admin-1", name: "Ana Paula" },
      { id: "secretaria-1", name: "Júlia Recepção" },
    ]);
    const module = await Test.createTestingModule({
      providers: [
        TermDocumentService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AnamnesisCryptoService, useValue: crypto },
        { provide: AuditService, useValue: auditMock },
        { provide: TermSignService, useValue: signMock },
        { provide: TermPdfService, useValue: pdfMock },
      ],
    }).compile();
    service = module.get(TermDocumentService);
  });

  describe("findAll", () => {
    it("filtra pela empresa e pelos filtros, ordena pelo envio e monta os itens", async () => {
      prismaMock.termDocument.findMany.mockResolvedValue([
        row({
          status: "SIGNED",
          pdfGeneratedAt: new Date(),
          signatures: [
            { role: "PROFESSIONAL", signedAt: PRO_SIGNED },
            { role: "CLIENT", signedAt: CLIENT_SIGNED },
          ],
        }),
        row({ id: "doc-2", signatures: [] }),
      ]);
      prismaMock.termDocument.count.mockResolvedValue(12);
      const from = new Date("2026-12-01T03:00:00Z");
      const to = new Date("2026-12-31T02:59:59Z");

      const result = await service.findAll(
        {
          page: 2,
          limit: 10,
          clientId: "client-1",
          batchId: "batch-1",
          status: "SIGNED",
          from,
          to,
        },
        adminUser,
      );

      const where = {
        companyId: COMPANY_ID,
        clientId: "client-1",
        batchId: "batch-1",
        status: "SIGNED",
        sentAt: { gte: from, lte: to },
      };
      expect(prismaMock.termDocument.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where,
          orderBy: [{ sentAt: "desc" }, { id: "asc" }],
          skip: 10,
          take: 10,
        }),
      );
      expect(prismaMock.termDocument.count).toHaveBeenCalledWith({ where });
      expect(result).toEqual({
        items: [
          {
            id: "doc-1",
            batchId: "batch-1",
            title: "Termo de consentimento",
            status: "SIGNED",
            // Nomes congelados no envio, não os do cadastro atual.
            client: { id: "client-1", name: "Maria Souza (no envio)" },
            professional: { id: "prof-1", name: "Dra. Ana (no envio)" },
            sentAt: SENT,
            signedAt: { professional: PRO_SIGNED, client: CLIENT_SIGNED },
            pdfReady: true,
          },
          expect.objectContaining({
            id: "doc-2",
            signedAt: { professional: null, client: null },
            pdfReady: false,
          }),
        ],
        total: 12,
        page: 2,
        limit: 10,
      });
      // A listagem não abre o conteúdo cifrado.
      expect(result.items[0]).not.toHaveProperty("body");
      // Nem consulta a fila de tarefas (pdfFailed é só do detalhe).
      expect(result.items[0]).not.toHaveProperty("pdfFailed");
      expect(pdfMock.isPdfFailed).not.toHaveBeenCalled();
    });

    it("depois de renomear no cadastro, a lista segue com o nome do envio", async () => {
      prismaMock.termDocument.findMany.mockResolvedValue([
        row({
          client: { id: "client-1", name: "Maria Renomeada" },
          professional: { id: "prof-1", name: "Ana Renomeada" },
        }),
      ]);
      prismaMock.termDocument.count.mockResolvedValue(1);
      const { items } = await service.findAll(
        { page: 1, limit: 10 },
        adminUser,
      );
      expect(items[0].client).toEqual({
        id: "client-1",
        name: "Maria Souza (no envio)",
      });
      expect(items[0].professional).toEqual({
        id: "prof-1",
        name: "Dra. Ana (no envio)",
      });
    });

    it("se um conteúdo não abre, usa o nome atual do cadastro só nessa linha e avisa", async () => {
      const warn = vi
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      prismaMock.termDocument.findMany.mockResolvedValue([
        row({ id: "doc-ruim", content: "lixo-nao-cifrado" }),
        row({ id: "doc-bom" }),
      ]);
      prismaMock.termDocument.count.mockResolvedValue(2);
      const { items } = await service.findAll(
        { page: 1, limit: 10 },
        adminUser,
      );
      expect(items[0].client.name).toBe("Maria Souza Lima");
      expect(items[0].professional.name).toBe("Ana Paula");
      expect(items[1].client.name).toBe("Maria Souza (no envio)");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("doc-ruim"));
      warn.mockRestore();
    });

    it("sem filtros: só a empresa", async () => {
      prismaMock.termDocument.findMany.mockResolvedValue([]);
      prismaMock.termDocument.count.mockResolvedValue(0);
      await service.findAll({ page: 1, limit: 10 }, adminUser);
      expect(prismaMock.termDocument.count).toHaveBeenCalledWith({
        where: { companyId: COMPANY_ID },
      });
    });
  });

  describe("findOne", () => {
    it("monta o detalhe com o conteúdo congelado, as assinaturas e quem estava no painel", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({
          status: "AWAITING_PROFESSIONAL",
          signatures: [clientSignature],
        }),
      );

      const detail = await service.findOne("doc-1", adminUser);

      expect(prismaMock.termDocument.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "doc-1", companyId: COMPANY_ID },
        }),
      );
      expect(prismaMock.user.findMany).toHaveBeenCalledWith({
        where: { id: { in: ["secretaria-1"] }, companyId: COMPANY_ID },
        select: { id: true, name: true },
      });
      expect(detail).toEqual({
        id: "doc-1",
        batchId: "batch-1",
        title: "Termo de consentimento",
        subtitle: "Toxina botulínica",
        status: "AWAITING_PROFESSIONAL",
        // Nomes do envio (congelados), não os do cadastro atual.
        client: { id: "client-1", name: "Maria Souza (no envio)" },
        professional: { id: "prof-1", name: "Dra. Ana (no envio)" },
        sentAt: SENT,
        signedAt: { professional: null, client: CLIENT_SIGNED },
        pdfReady: false,
        pdfFailed: false,
        body: frozen.body,
        checkItems: frozen.checkItems,
        // Documento no formato antigo (só fieldValues): rótulo vem da chave.
        fields: [{ label: "produto", type: "TEXT", value: "Toxina" }],
        clientChecked: ["imagem"],
        signatures: [
          {
            role: "CLIENT",
            method: "IN_PERSON",
            style: "DRAWN",
            signedAt: CLIENT_SIGNED,
            panelUserName: "Júlia Recepção",
          },
        ],
        cancelReason: null,
        revokeReason: null,
        cancelledAt: null,
        revokedAt: null,
        canSignAsProfessional: true,
      });
    });

    it("formato novo: devolve os campos com rótulo, tipo e valor, na ordem gravada", async () => {
      const fields = [
        {
          mergeKey: "TEXT:produto",
          label: "Produto",
          type: "TEXT",
          value: "Toxina",
        },
        {
          mergeKey: "DATE:retorno",
          label: "Retorno",
          type: "DATE",
          value: "2026-12-20",
        },
      ];
      const rest = { ...frozen, fieldValues: undefined };
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ content: crypto.encrypt(JSON.stringify({ ...rest, fields })) }),
      );

      const detail = await service.findOne("doc-1", adminUser);

      expect(detail.fields).toEqual([
        { label: "Produto", type: "TEXT", value: "Toxina" },
        { label: "Retorno", type: "DATE", value: "2026-12-20" },
      ]);
      expect(detail).not.toHaveProperty("fieldValues");
    });

    it("documento sem campos nenhum (nem formato antigo): fields vazio, sem lançar", async () => {
      const rest = { ...frozen, fieldValues: undefined };
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ content: crypto.encrypt(JSON.stringify(rest)) }),
      );

      const detail = await service.findOne("doc-1", adminUser);

      expect(detail.fields).toEqual([]);
    });

    it("cliente ainda não assinou: clientChecked null", async () => {
      const detail = await service.findOne("doc-1", adminUser);
      expect(detail.clientChecked).toBeNull();
      expect(detail.signatures).toEqual([]);
    });

    it("canSignAsProfessional: só o profissional do termo, enquanto falta a assinatura dele", async () => {
      // Secretária (não vinculada ao profissional do termo).
      prismaMock.user.findUnique.mockResolvedValue({ peopleId: "outra" });
      expect(
        (await service.findOne("doc-1", adminUser)).canSignAsProfessional,
      ).toBe(false);
      prismaMock.user.findUnique.mockResolvedValue({ peopleId: null });
      expect(
        (await service.findOne("doc-1", adminUser)).canSignAsProfessional,
      ).toBe(false);

      // O profissional já assinou.
      prismaMock.user.findUnique.mockResolvedValue({ peopleId: "prof-1" });
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ status: "AWAITING_CLIENT", signatures: [proSignature] }),
      );
      expect(
        (await service.findOne("doc-1", adminUser)).canSignAsProfessional,
      ).toBe(false);

      // Cancelado antes de ele assinar.
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ status: "CANCELLED" }),
      );
      expect(
        (await service.findOne("doc-1", adminUser)).canSignAsProfessional,
      ).toBe(false);
    });

    it("pdfFailed vem da fila de tarefas, consultada com o próprio termo", async () => {
      const signed = row({ status: "SIGNED" });
      prismaMock.termDocument.findFirst.mockResolvedValue(signed);
      pdfMock.isPdfFailed.mockResolvedValue(true);

      const detail = await service.findOne("doc-1", adminUser);

      expect(detail.pdfFailed).toBe(true);
      expect(detail.pdfReady).toBe(false);
      expect(pdfMock.isPdfFailed).toHaveBeenCalledWith(signed);
    });

    it("termo de outra empresa: 404", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);
      await expect(service.findOne("doc-1", adminUser)).rejects.toThrow(
        new NotFoundException("Documento não encontrado"),
      );
    });
  });

  describe("retryPdf", () => {
    it("põe a geração de novo na fila e devolve o detalhe", async () => {
      const detail = await service.retryPdf("doc-1", adminUser);

      expect(pdfMock.retry).toHaveBeenCalledWith("doc-1", adminUser);
      expect(detail.id).toBe("doc-1");
    });

    it("recusa da geração (409) chega a quem chamou", async () => {
      pdfMock.retry.mockRejectedValue(
        new ConflictException("O documento não precisa ser gerado de novo"),
      );
      await expect(service.retryPdf("doc-1", adminUser)).rejects.toThrow(
        "O documento não precisa ser gerado de novo",
      );
    });
  });

  describe("assinaturas", () => {
    it("profissional: assina na transação e devolve o detalhe", async () => {
      const detail = await service.signAsProfessional(
        "doc-1",
        adminUser,
        "10.0.0.1",
        "Mozilla",
      );
      expect(signMock.signAsProfessional).toHaveBeenCalledWith(
        prismaMock,
        "doc-1",
        adminUser,
        "10.0.0.1",
        "Mozilla",
      );
      expect(detail.id).toBe("doc-1");
    });

    it("secretária tentando assinar pelo profissional: o 403 chega a quem chamou", async () => {
      signMock.signAsProfessional.mockRejectedValue(
        new ForbiddenException(
          "Só o profissional responsável assina este documento",
        ),
      );
      await expect(
        service.signAsProfessional("doc-1", adminUser),
      ).rejects.toThrow("Só o profissional responsável assina este documento");
    });

    it("presencial: repassa os dados e devolve o detalhe", async () => {
      const dto = {
        document: "12345678901",
        birthDate: "1990-05-17",
        image: "data:image/png;base64,AAAA",
        checkedItems: [],
      };
      const detail = await service.signInPerson(
        "doc-1",
        dto,
        adminUser,
        "10.0.0.2",
        "Tablet",
      );
      expect(signMock.signClient).toHaveBeenCalledWith(
        "doc-1",
        dto,
        { companyId: COMPANY_ID, userId: adminUser.id, clientAccountId: null },
        "IN_PERSON",
        "10.0.0.2",
        "Tablet",
      );
      expect(detail.id).toBe("doc-1");
    });
  });

  describe("cancel", () => {
    it("termo aguardando assinatura: cancela com motivo, quem e quando, e audita", async () => {
      const detail = await service.cancel(
        "doc-1",
        "Enviado por engano",
        adminUser,
        "10.0.0.1",
      );

      expect(prismaMock.termDocument.updateMany).toHaveBeenCalledWith({
        where: { id: "doc-1", status: "AWAITING_BOTH" },
        data: {
          status: "CANCELLED",
          cancelReason: "Enviado por engano",
          cancelledAt: expect.any(Date) as unknown,
          cancelledById: adminUser.id,
        },
      });
      expect(auditMock.record).toHaveBeenCalledWith(
        {
          companyId: COMPANY_ID,
          userId: adminUser.id,
          action: "TERM_CANCELLED",
          entityType: "TERM",
          entityId: "doc-1",
          clientId: "client-1",
          ip: "10.0.0.1",
        },
        prismaMock,
      );
      expect(detail.id).toBe("doc-1");
    });

    it.each(["SIGNED", "CANCELLED", "REVOKED"])(
      "termo %s: 409 sem mudar nada",
      async (status) => {
        prismaMock.termDocument.findFirst.mockResolvedValue(row({ status }));
        await expect(
          service.cancel("doc-1", "Motivo", adminUser),
        ).rejects.toThrow(
          new ConflictException("Este documento não pode mais ser cancelado"),
        );
        expect(prismaMock.termDocument.updateMany).not.toHaveBeenCalled();
        expect(auditMock.record).not.toHaveBeenCalled();
      },
    );

    it("assinado entre a leitura e a gravação: 409 sem auditar", async () => {
      prismaMock.termDocument.updateMany.mockResolvedValue({ count: 0 });
      await expect(
        service.cancel("doc-1", "Motivo", adminUser),
      ).rejects.toThrow("Este documento não pode mais ser cancelado");
      expect(auditMock.record).not.toHaveBeenCalled();
    });

    it("termo de outra empresa: 404", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);
      await expect(
        service.cancel("doc-1", "Motivo", adminUser),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("revoke", () => {
    it("termo assinado: registra a revogação e audita", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ status: "SIGNED" }),
      );
      await service.revoke("doc-1", "Pedido da cliente", adminUser, "10.0.0.1");

      expect(prismaMock.termDocument.updateMany).toHaveBeenCalledWith({
        where: { id: "doc-1", status: "SIGNED" },
        data: {
          status: "REVOKED",
          revokeReason: "Pedido da cliente",
          revokedAt: expect.any(Date) as unknown,
          revokedById: adminUser.id,
        },
      });
      expect(auditMock.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "TERM_REVOKED",
          entityId: "doc-1",
          clientId: "client-1",
        }),
        prismaMock,
      );
    });

    it.each(["AWAITING_BOTH", "AWAITING_CLIENT", "CANCELLED", "REVOKED"])(
      "termo %s: 409 sem mudar nada",
      async (status) => {
        prismaMock.termDocument.findFirst.mockResolvedValue(row({ status }));
        await expect(
          service.revoke("doc-1", "Motivo", adminUser),
        ).rejects.toThrow(
          new ConflictException("Só um documento assinado pode ser revogado"),
        );
        expect(prismaMock.termDocument.updateMany).not.toHaveBeenCalled();
        expect(auditMock.record).not.toHaveBeenCalled();
      },
    );
  });
  describe("revokeByClient", () => {
    const ctx = { companyId: COMPANY_ID, clientAccountId: "account-1" };

    it("termo assinado: REVOKED por cliente, sem usuário nem motivo, e audita com a conta", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ status: "SIGNED" }),
      );

      await service.revokeByClient("doc-1", ctx, "10.0.0.1");

      expect(prismaMock.termDocument.updateMany).toHaveBeenCalledWith({
        where: { id: "doc-1", status: "SIGNED" },
        data: {
          status: "REVOKED",
          revokedAt: expect.any(Date) as unknown,
          revokedByClient: true,
          revokedById: null,
          revokeReason: null,
        },
      });
      expect(auditMock.record).toHaveBeenCalledWith(
        expect.objectContaining({
          companyId: COMPANY_ID,
          userId: null,
          clientAccountId: "account-1",
          action: "TERM_REVOKED",
          entityId: "doc-1",
          clientId: "client-1",
          ip: "10.0.0.1",
        }),
        prismaMock,
      );
    });

    it.each(["AWAITING_BOTH", "AWAITING_PROFESSIONAL", "CANCELLED", "REVOKED"])(
      "termo %s: 409 sem mudar nada",
      async (status) => {
        prismaMock.termDocument.findFirst.mockResolvedValue(row({ status }));

        await expect(service.revokeByClient("doc-1", ctx)).rejects.toThrow(
          new ConflictException("Só um documento assinado pode ser revogado"),
        );
        expect(prismaMock.termDocument.updateMany).not.toHaveBeenCalled();
        expect(auditMock.record).not.toHaveBeenCalled();
      },
    );

    it("corrida com o painel: quem perde o update guardado recebe 409 e não audita", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ status: "SIGNED" }),
      );
      prismaMock.termDocument.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.revokeByClient("doc-1", ctx)).rejects.toThrow(
        new ConflictException("Só um documento assinado pode ser revogado"),
      );
      expect(auditMock.record).not.toHaveBeenCalled();
    });

    it("termo de outra empresa: 404", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);

      await expect(service.revokeByClient("doc-1", ctx)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
