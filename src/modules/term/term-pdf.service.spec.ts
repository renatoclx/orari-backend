import { ConflictException, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminUser,
  COMPANY_ID,
} from "../../../test/fixtures/authenticated-users";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import { JobRunner } from "../../common/jobs/job-runner";
import { LocalFileStorage } from "../../common/storage/local-file-storage.service";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { AuditService } from "../audit/audit.service";
import { TermFileStorage } from "./term-file-storage";
import { TermPdfService } from "./term-pdf.service";

const crypto = new AnamnesisCryptoService({
  getOrThrow: () => "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
} as unknown as ConfigService);

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const DOCUMENT_ID = "6f1c2b0e-8a41-4d55-9c1a-0a5b2f3d4e5f";
const TEMP = `${DOCUMENT_ID}.ab12cd34.tmp`;

const frozen = {
  body: {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Eu, " },
          { type: "text", text: "Maria" },
        ],
      },
    ],
  },
  checkItems: [{ key: "imagem", label: "Autorizo as imagens" }],
  fieldValues: {},
  client: { name: "Maria", document: "12345678901", birthDate: "1990-05-17" },
  professional: { name: "Dra. Ana", registration: "Coren 1" },
};

const signature = (role: string, over: Record<string, unknown> = {}) => ({
  role,
  method: role === "CLIENT" ? "IN_PERSON" : "PANEL",
  style: role === "CLIENT" ? "DRAWN" : "TYPED",
  image: crypto.encrypt(PNG),
  signedAt: new Date("2026-12-10T13:05:00Z"),
  ip: "10.0.0.1",
  userAgent: "Chrome",
  panelUserId: "admin-1",
  checkedItems: role === "CLIENT" ? ["imagem"] : null,
  ...over,
});

const document = (over: Record<string, unknown> = {}) => ({
  id: DOCUMENT_ID,
  title: "Termo",
  subtitle: null,
  status: "SIGNED",
  clientId: "client-1",
  sentAt: new Date("2026-12-10T12:00:00Z"),
  pdfGeneratedAt: null,
  content: crypto.encrypt(JSON.stringify(frozen)),
  templateVersion: { version: 2, template: { name: "Consentimento" } },
  company: {
    corporateReason: "Aurora LTDA",
    fantasyName: "Studio Aurora",
    timezone: "America/Fortaleza",
    logoUrl: null,
    contacts: [{ phone: "84999990000" }],
    addresses: [
      {
        cep: "59000000",
        street: "Rua A",
        number: "10",
        complement: null,
        neighborhood: "Centro",
        city: { name: "Natal", state: { acronym: "RN" } },
      },
    ],
  },
  signatures: [signature("PROFESSIONAL"), signature("CLIENT")],
  ...over,
});

describe("TermPdfService", () => {
  let service: TermPdfService;
  const prismaMock = {
    termDocument: { findFirst: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    user: { findMany: vi.fn() },
  };
  const queueMock = { enqueue: vi.fn() };
  const auditMock = { record: vi.fn() };
  const fileMock = {
    saveTemp: vi.fn(),
    commit: vi.fn(),
    discard: vi.fn(),
    read: vi.fn(),
  };
  const runnerMock = { register: vi.fn() };
  const logoStorageMock = { read: vi.fn() };

  beforeEach(async () => {
    vi.resetAllMocks();
    prismaMock.termDocument.findFirst.mockResolvedValue(document());
    prismaMock.termDocument.updateMany.mockResolvedValue({ count: 1 });
    fileMock.saveTemp.mockResolvedValue(TEMP);
    prismaMock.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prismaMock),
    );
    prismaMock.user.findMany.mockResolvedValue([
      { id: "admin-1", name: "Ana Paula" },
    ]);
    const module = await Test.createTestingModule({
      providers: [
        TermPdfService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AnamnesisCryptoService, useValue: crypto },
        { provide: AuditService, useValue: auditMock },
        { provide: TermFileStorage, useValue: fileMock },
        { provide: JobRunner, useValue: runnerMock },
        { provide: LocalFileStorage, useValue: logoStorageMock },
        { provide: JOB_QUEUE, useValue: queueMock },
      ],
    }).compile();
    service = module.get(TermPdfService);
  });

  it("registra o tratador term.generate-pdf no executor de tarefas", () => {
    service.onModuleInit();

    expect(runnerMock.register).toHaveBeenCalledWith(
      expect.objectContaining({ type: "term.generate-pdf" }),
    );
  });

  describe("generate", () => {
    it("grava num temporário, registra o SHA-256 do arquivo sem cifra e só então renomeia", async () => {
      await service.generate(DOCUMENT_ID);

      expect(fileMock.saveTemp).toHaveBeenCalledWith(
        DOCUMENT_ID,
        expect.any(Buffer),
      );
      const [, pdf] = fileMock.saveTemp.mock.calls[0] as [string, Buffer];
      expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
      expect(prismaMock.termDocument.updateMany).toHaveBeenCalledWith({
        where: { id: DOCUMENT_ID, pdfGeneratedAt: null },
        data: {
          pdfSha256: createHash("sha256").update(pdf).digest("hex"),
          pdfGeneratedAt: expect.any(Date) as Date,
        },
      });
      expect(fileMock.commit).toHaveBeenCalledWith(DOCUMENT_ID, TEMP);
      expect(fileMock.discard).not.toHaveBeenCalled();
      const order = (m: { mock: { invocationCallOrder: number[] } }) =>
        m.mock.invocationCallOrder[0];
      expect(order(fileMock.saveTemp)).toBeLessThan(
        order(prismaMock.termDocument.updateMany),
      );
      expect(order(prismaMock.termDocument.updateMany)).toBeLessThan(
        order(fileMock.commit),
      );
    });

    it("perdeu a corrida (outra execução já registrou): apaga o temporário e não renomeia", async () => {
      prismaMock.termDocument.updateMany.mockResolvedValue({ count: 0 });

      await service.generate(DOCUMENT_ID);

      expect(fileMock.discard).toHaveBeenCalledWith(TEMP);
      expect(fileMock.commit).not.toHaveBeenCalled();
    });

    it("rename falha: o erro sobe dentro da transação (registro desfeito), o temporário é apagado", async () => {
      fileMock.commit.mockRejectedValue(new Error("rename"));
      // Transação de verdade desfaz ao lançar; o mock só repassa o erro.
      let thrownInside = false;
      prismaMock.$transaction.mockImplementation(
        async (fn: (tx: unknown) => unknown) => {
          try {
            return await fn(prismaMock);
          } catch (error) {
            thrownInside = true;
            throw error;
          }
        },
      );

      await expect(service.generate(DOCUMENT_ID)).rejects.toThrow("rename");
      expect(thrownInside).toBe(true);
      expect(fileMock.discard).toHaveBeenCalledWith(TEMP);
    });

    it("falha ao registrar no banco: apaga o temporário e lança (a fila tenta de novo)", async () => {
      prismaMock.termDocument.updateMany.mockRejectedValue(new Error("banco"));

      await expect(service.generate(DOCUMENT_ID)).rejects.toThrow("banco");
      expect(fileMock.discard).toHaveBeenCalledWith(TEMP);
      expect(fileMock.commit).not.toHaveBeenCalled();
    });

    it("documento que já tem PDF: não faz nada (tarefa retomada)", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        document({ pdfGeneratedAt: new Date() }),
      );

      await service.generate(DOCUMENT_ID);

      expect(fileMock.saveTemp).not.toHaveBeenCalled();
      expect(prismaMock.termDocument.updateMany).not.toHaveBeenCalled();
    });

    it("falha ao gravar o arquivo: lança e não registra nada (a fila tenta de novo)", async () => {
      fileMock.saveTemp.mockRejectedValue(new Error("disco cheio"));

      await expect(service.generate(DOCUMENT_ID)).rejects.toThrow(
        "disco cheio",
      );
      expect(prismaMock.termDocument.updateMany).not.toHaveBeenCalled();
    });

    it("erro do pdfmake (imagem corrompida): lança e não grava nem registra", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        document({
          signatures: [
            signature("PROFESSIONAL", {
              image: crypto.encrypt("data:image/png;base64,AAAA"),
            }),
            signature("CLIENT"),
          ],
        }),
      );

      await expect(service.generate(DOCUMENT_ID)).rejects.toThrow();
      expect(fileMock.saveTemp).not.toHaveBeenCalled();
      expect(prismaMock.termDocument.updateMany).not.toHaveBeenCalled();
    });

    it("documento inexistente: não faz nada", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);

      await service.generate(DOCUMENT_ID);

      expect(fileMock.saveTemp).not.toHaveBeenCalled();
    });
  });

  describe("download", () => {
    it("termo ainda não assinado: 409 dizendo isso, sem ler arquivo", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue({
        id: DOCUMENT_ID,
        clientId: "client-1",
        status: "AWAITING_CLIENT",
        pdfGeneratedAt: null,
      });

      await expect(service.download(DOCUMENT_ID, adminUser)).rejects.toThrow(
        new ConflictException("Este documento ainda não foi assinado"),
      );
      expect(fileMock.read).not.toHaveBeenCalled();
    });

    it("cancelado (nunca assinado): 409 de não assinado", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue({
        id: DOCUMENT_ID,
        clientId: "client-1",
        status: "CANCELLED",
        pdfGeneratedAt: null,
      });

      await expect(service.download(DOCUMENT_ID, adminUser)).rejects.toThrow(
        new ConflictException("Este documento ainda não foi assinado"),
      );
    });

    it("sem PDF pronto: 409 com a mensagem combinada, sem ler arquivo", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue({
        id: DOCUMENT_ID,
        clientId: "client-1",
        status: "SIGNED",
        pdfGeneratedAt: null,
      });

      const result = service.download(DOCUMENT_ID, adminUser, "1.1.1.1");

      await expect(result).rejects.toThrow(
        new ConflictException(
          "O documento ainda está sendo gerado. Tente de novo em instantes",
        ),
      );
      expect(fileMock.read).not.toHaveBeenCalled();
      expect(auditMock.record).not.toHaveBeenCalled();
    });

    it("arquivo sumiu do disco: 409 igual, nunca 500, e registra erro", async () => {
      const logged = vi
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => undefined);
      prismaMock.termDocument.findFirst.mockResolvedValue({
        id: DOCUMENT_ID,
        clientId: "client-1",
        status: "REVOKED",
        pdfGeneratedAt: new Date(),
      });
      fileMock.read.mockResolvedValue(null);

      await expect(service.download(DOCUMENT_ID, adminUser)).rejects.toThrow(
        new ConflictException(
          "O documento ainda está sendo gerado. Tente de novo em instantes",
        ),
      );
      expect(logged).toHaveBeenCalledWith(
        `PDF do termo ${DOCUMENT_ID} registrado como gerado, mas o arquivo não foi lido`,
      );
      expect(auditMock.record).not.toHaveBeenCalled();
      logged.mockRestore();
    });

    it("com PDF: devolve os bytes e audita TERM_PDF_DOWNLOADED", async () => {
      const bytes = Buffer.from("%PDF-1.7 ok");
      prismaMock.termDocument.findFirst.mockResolvedValue({
        id: DOCUMENT_ID,
        clientId: "client-1",
        status: "SIGNED",
        pdfGeneratedAt: new Date(),
      });
      fileMock.read.mockResolvedValue(bytes);

      const result = await service.download(DOCUMENT_ID, adminUser, "1.1.1.1");

      expect(result).toBe(bytes);
      expect(prismaMock.termDocument.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: DOCUMENT_ID, companyId: COMPANY_ID },
        }),
      );
      expect(auditMock.record).toHaveBeenCalledWith(
        expect.objectContaining({
          companyId: COMPANY_ID,
          userId: adminUser.id,
          action: "TERM_PDF_DOWNLOADED",
          entityType: "TERM",
          entityId: DOCUMENT_ID,
          clientId: "client-1",
          ip: "1.1.1.1",
        }),
      );
    });

    describe("downloadForAccount", () => {
      const ctx = { companyId: COMPANY_ID, clientAccountId: "account-1" };

      it("com PDF: devolve os bytes e audita com a conta, sem usuário", async () => {
        const bytes = Buffer.from("%PDF-1.7 ok");
        prismaMock.termDocument.findFirst.mockResolvedValue({
          id: DOCUMENT_ID,
          clientId: "client-1",
          status: "SIGNED",
          pdfGeneratedAt: new Date(),
        });
        fileMock.read.mockResolvedValue(bytes);

        const result = await service.downloadForAccount(
          DOCUMENT_ID,
          ctx,
          "2.2.2.2",
        );

        expect(result).toBe(bytes);
        expect(auditMock.record).toHaveBeenCalledWith(
          expect.objectContaining({
            companyId: COMPANY_ID,
            userId: null,
            clientAccountId: "account-1",
            action: "TERM_PDF_DOWNLOADED",
            entityId: DOCUMENT_ID,
            clientId: "client-1",
            ip: "2.2.2.2",
          }),
        );
      });

      it("PDF não pronto: 409 sem auditar", async () => {
        prismaMock.termDocument.findFirst.mockResolvedValue({
          id: DOCUMENT_ID,
          clientId: "client-1",
          status: "SIGNED",
          pdfGeneratedAt: null,
        });

        await expect(
          service.downloadForAccount(DOCUMENT_ID, ctx),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(auditMock.record).not.toHaveBeenCalled();
      });

      it("aguardando assinatura: 409 de não assinado", async () => {
        prismaMock.termDocument.findFirst.mockResolvedValue({
          id: DOCUMENT_ID,
          clientId: "client-1",
          status: "AWAITING_CLIENT",
          pdfGeneratedAt: null,
        });

        await expect(
          service.downloadForAccount(DOCUMENT_ID, ctx),
        ).rejects.toThrow(
          new ConflictException("Este documento ainda não foi assinado"),
        );
      });
    });

    it("termo de outra empresa ou inexistente: 404", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);

      await expect(
        service.download(DOCUMENT_ID, adminUser),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("isPdfFailed", () => {
    const state = (active: boolean | null, latest: string | null) =>
      prismaMock.$queryRaw.mockResolvedValue([{ active, latest }]);
    const signed = { id: DOCUMENT_ID, status: "SIGNED", pdfGeneratedAt: null };

    it("última tarefa FAILED e nenhuma na fila: true (uma consulta só)", async () => {
      state(false, "FAILED");

      await expect(service.isPdfFailed(signed as never)).resolves.toBe(true);
      expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
      const [sql, ...values] = prismaMock.$queryRaw.mock.calls[0] as [
        string[],
        ...unknown[],
      ];
      expect(sql.join(" ")).toContain("payload->>'documentId'");
      expect(values).toEqual(["term.generate-pdf", DOCUMENT_ID]);
    });

    it("revogado sem PDF e tarefa FAILED: true", async () => {
      state(false, "FAILED");
      await expect(
        service.isPdfFailed({ ...signed, status: "REVOKED" } as never),
      ).resolves.toBe(true);
    });

    it("ainda na fila, ou nova tentativa depois da falha: false", async () => {
      state(true, "FAILED");
      await expect(service.isPdfFailed(signed as never)).resolves.toBe(false);
      state(true, "PENDING");
      await expect(service.isPdfFailed(signed as never)).resolves.toBe(false);
    });

    it("sem nenhuma tarefa: false", async () => {
      state(null, null);
      await expect(service.isPdfFailed(signed as never)).resolves.toBe(false);
    });

    it("com PDF ou não assinado: false sem consultar a fila", async () => {
      await expect(
        service.isPdfFailed({ ...signed, pdfGeneratedAt: new Date() } as never),
      ).resolves.toBe(false);
      await expect(
        service.isPdfFailed({ ...signed, status: "AWAITING_CLIENT" } as never),
      ).resolves.toBe(false);
      expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("retry", () => {
    const NO_RETRY = new ConflictException(
      "O documento não precisa ser gerado de novo",
    );
    const stored = (over: Record<string, unknown> = {}) =>
      prismaMock.termDocument.findFirst.mockResolvedValue({
        id: DOCUMENT_ID,
        status: "SIGNED",
        pdfGeneratedAt: null,
        ...over,
      });

    it("assinado, sem PDF e sem tarefa na fila: enfileira a geração de novo", async () => {
      stored();
      prismaMock.$queryRaw.mockResolvedValue([
        { active: false, latest: "FAILED" },
      ]);

      await service.retry(DOCUMENT_ID, adminUser);

      expect(prismaMock.termDocument.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: DOCUMENT_ID, companyId: COMPANY_ID },
        }),
      );
      expect(queueMock.enqueue).toHaveBeenCalledWith("term.generate-pdf", {
        documentId: DOCUMENT_ID,
      });
    });

    it("tarefa ainda na fila: 409 sem enfileirar", async () => {
      stored();
      prismaMock.$queryRaw.mockResolvedValue([
        { active: true, latest: "RUNNING" },
      ]);

      await expect(service.retry(DOCUMENT_ID, adminUser)).rejects.toThrow(
        NO_RETRY,
      );
      expect(queueMock.enqueue).not.toHaveBeenCalled();
    });

    it("já tem PDF ou não está assinado: 409 sem enfileirar", async () => {
      stored({ pdfGeneratedAt: new Date() });
      await expect(service.retry(DOCUMENT_ID, adminUser)).rejects.toThrow(
        NO_RETRY,
      );
      stored({ status: "AWAITING_BOTH" });
      await expect(service.retry(DOCUMENT_ID, adminUser)).rejects.toThrow(
        NO_RETRY,
      );
      expect(queueMock.enqueue).not.toHaveBeenCalled();
    });

    it("termo de outra empresa ou inexistente: 404", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);
      await expect(
        service.retry(DOCUMENT_ID, adminUser),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
  describe("comprovante de revogação", () => {
    const revoked = (over: Record<string, unknown> = {}) =>
      document({
        status: "REVOKED",
        pdfSha256: "b".repeat(64),
        pdfGeneratedAt: new Date(),
        revokedAt: new Date("2026-12-14T15:30:00Z"),
        revokedByClient: false,
        revokeReason: "Mudei de ideia",
        revokedBy: { name: "Júlia Recepção" },
        ...over,
      });
    const ctx = { companyId: COMPANY_ID, clientAccountId: "account-1" };

    it("gera o PDF na hora, sem gravar arquivo, e audita com o mesmo código de ação", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(revoked());

      const pdf = await service.downloadRevocation(
        DOCUMENT_ID,
        adminUser,
        "1.1.1.1",
      );

      expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
      expect(prismaMock.termDocument.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: DOCUMENT_ID, companyId: COMPANY_ID },
        }),
      );
      expect(fileMock.saveTemp).not.toHaveBeenCalled();
      expect(queueMock.enqueue).not.toHaveBeenCalled();
      expect(auditMock.record).toHaveBeenCalledWith(
        expect.objectContaining({
          companyId: COMPANY_ID,
          userId: adminUser.id,
          action: "TERM_PDF_DOWNLOADED",
          entityType: "TERM",
          entityId: DOCUMENT_ID,
          clientId: "client-1",
          ip: "1.1.1.1",
          details: { document: "REVOCATION_RECEIPT" },
        }),
      );
    });

    it("pelo app: audita com a conta, sem usuário", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        revoked({ revokedByClient: true, revokedBy: null }),
      );

      const pdf = await service.downloadRevocationForAccount(
        DOCUMENT_ID,
        ctx,
        "2.2.2.2",
      );

      expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
      expect(auditMock.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: null,
          clientAccountId: "account-1",
          details: { document: "REVOCATION_RECEIPT" },
        }),
      );
    });

    it("termo que não está revogado: 409 sem auditar", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        revoked({ status: "SIGNED" }),
      );

      await expect(
        service.downloadRevocation(DOCUMENT_ID, adminUser),
      ).rejects.toThrow(
        new ConflictException("Este documento não foi revogado"),
      );
      expect(auditMock.record).not.toHaveBeenCalled();
    });

    it("revogado antes de o PDF ficar pronto (sem código): 409", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        revoked({ pdfSha256: null, pdfGeneratedAt: null }),
      );

      await expect(
        service.downloadRevocation(DOCUMENT_ID, adminUser),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(auditMock.record).not.toHaveBeenCalled();
    });

    it("outra empresa ou inexistente: 404", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);

      await expect(
        service.downloadRevocation(DOCUMENT_ID, adminUser),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.downloadRevocationForAccount(DOCUMENT_ID, ctx),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
