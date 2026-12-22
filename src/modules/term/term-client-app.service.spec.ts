import { NotFoundException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../../prisma/prisma.service";
import type { CompanyAccessService } from "../company-access/company-access.service";
import type { TermAppService } from "./term-app.service";
import { ClientSignatureService } from "./client-signature.service";
import { TermClientAppService } from "./term-client-app.service";
import type { TermDocumentService } from "./term-document.service";
import type { TermPdfService } from "./term-pdf.service";
import type { TermSignService } from "./term-sign.service";

const ACCOUNT = "account-1";
const OWNER = { clientId: { in: ["person-a"] } };

const item = (id: string, status: string) => ({
  id,
  title: "Termo",
  status,
  sentAt: new Date("2026-12-10T10:00:00Z"),
  clientName: "Maria",
  placeName: "Studio Aurora",
  pdfReady: false,
});

describe("TermClientAppService", () => {
  const prismaMock = {
    people: { findMany: vi.fn() },
    termDocument: { findFirst: vi.fn(), count: vi.fn() },
  };
  const accessMock = { can: vi.fn() };
  const appMock = { list: vi.fn(), findOneFull: vi.fn() };
  const signMock = { verifyIdentity: vi.fn(), signClient: vi.fn() };
  const documentMock = { revokeByClient: vi.fn() };
  const pdfMock = {
    downloadForAccount: vi.fn(),
    downloadRevocationForAccount: vi.fn(),
  };
  const signatureMock = { remember: vi.fn() };
  const service = new TermClientAppService(
    prismaMock as unknown as PrismaService,
    accessMock as unknown as CompanyAccessService,
    appMock as unknown as TermAppService,
    signMock as unknown as TermSignService,
    documentMock as unknown as TermDocumentService,
    pdfMock as unknown as TermPdfService,
    signatureMock as unknown as ClientSignatureService,
  );

  beforeEach(() => {
    vi.resetAllMocks();
    // Dois locais da conta; só o A tem a funcionalidade de termos.
    prismaMock.people.findMany.mockResolvedValue([
      { id: "person-a", companyId: "company-a" },
      { id: "person-b", companyId: "company-b" },
    ]);
    accessMock.can.mockImplementation((companyId: string) =>
      Promise.resolve(companyId === "company-a"),
    );
  });

  describe("list", () => {
    it("consulta só os cadastros da conta em locais com terms (Review Focus 1)", async () => {
      appMock.list.mockResolvedValue([]);

      await service.list(ACCOUNT);

      expect(prismaMock.people.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            clientAccountId: ACCOUNT,
            type: "CLIENT",
            deletedAt: null,
          },
        }),
      );
      expect(accessMock.can).toHaveBeenCalledWith("company-b", "terms", "view");
      expect(appMock.list).toHaveBeenCalledWith({
        clientId: { in: ["person-a"] },
        status: { in: ["AWAITING_BOTH", "AWAITING_CLIENT"] },
      });
    });

    it("divide em para assinar e assinados; cancelado nunca é pedido", async () => {
      appMock.list.mockImplementation((where: { status: { in: string[] } }) =>
        Promise.resolve(
          where.status.in.includes("AWAITING_BOTH")
            ? [item("t1", "AWAITING_CLIENT")]
            : [item("t2", "SIGNED")],
        ),
      );

      const result = await service.list(ACCOUNT);

      expect(result).toEqual({
        toSign: [item("t1", "AWAITING_CLIENT")],
        signed: [item("t2", "SIGNED")],
      });
      const statuses = (
        appMock.list.mock.calls as [{ status: { in: string[] } }][]
      ).flatMap(([where]) => where.status.in);
      expect(statuses.sort()).toEqual(
        [
          "AWAITING_BOTH",
          "AWAITING_CLIENT",
          "AWAITING_PROFESSIONAL",
          "REVOKED",
          "SIGNED",
        ].sort(),
      );
      expect(statuses).not.toContain("CANCELLED");
    });

    it("conta sem nenhum local com terms: lista vazia, sem erro", async () => {
      accessMock.can.mockResolvedValue(false);
      appMock.list.mockResolvedValue([]);

      await expect(service.list(ACCOUNT)).resolves.toEqual({
        toSign: [],
        signed: [],
      });
      expect(appMock.list).toHaveBeenCalledWith(
        expect.objectContaining({ clientId: { in: [] } }),
      );
    });
  });

  describe("pendingCount", () => {
    it("conta os para assinar dos locais com terms", async () => {
      prismaMock.termDocument.count.mockResolvedValue(3);

      await expect(service.pendingCount(ACCOUNT)).resolves.toBe(3);
      expect(prismaMock.termDocument.count).toHaveBeenCalledWith({
        where: {
          clientId: { in: ["person-a"] },
          status: { in: ["AWAITING_BOTH", "AWAITING_CLIENT"] },
        },
      });
    });
  });

  describe("findOne", () => {
    const detail = (status: string, revokedAt: Date | null = null) => ({
      ...item("t1", status),
      subtitle: null,
      body: { type: "doc", content: [] },
      checkItems: [],
      clientChecked: null,
      canSign: false,
      cancelled: false,
      revokedAt,
    });

    it("usa o filtro da conta com signerProfessionalId nulo; termo assinado pode ser revogado", async () => {
      appMock.findOneFull.mockResolvedValue(detail("SIGNED"));

      const result = await service.findOne(ACCOUNT, "t1");

      expect(appMock.findOneFull).toHaveBeenCalledWith("t1", OWNER, null);
      expect(result).toEqual(
        expect.objectContaining({ canRevoke: true, revokedAt: null }),
      );
    });

    it.each([
      ["AWAITING_BOTH", true],
      ["AWAITING_CLIENT", true],
      ["AWAITING_PROFESSIONAL", false],
      ["SIGNED", false],
      ["REVOKED", false],
      ["CANCELLED", false],
    ])("canSign do cliente em %s: %s", async (status, expected) => {
      appMock.findOneFull.mockResolvedValue(detail(status));

      expect((await service.findOne(ACCOUNT, "t1")).canSign).toBe(expected);
    });

    it("revogado devolve revokedAt e canRevoke falso", async () => {
      const at = new Date("2026-12-12T10:00:00Z");
      appMock.findOneFull.mockResolvedValue(detail("REVOKED", at));

      expect(await service.findOne(ACCOUNT, "t1")).toEqual(
        expect.objectContaining({ canRevoke: false, revokedAt: at }),
      );
    });

    it("termo de outra conta ou de local sem terms: 404", async () => {
      appMock.findOneFull.mockRejectedValue(
        new NotFoundException("Documento não encontrado"),
      );

      await expect(service.findOne(ACCOUNT, "outro")).rejects.toThrow(
        new NotFoundException("Documento não encontrado"),
      );
    });
  });

  describe("ações", () => {
    beforeEach(() => {
      // Termo do local A, do cadastro da conta.
      prismaMock.termDocument.findFirst.mockResolvedValue({
        id: "t1",
        companyId: "company-a",
        clientId: "person-a",
      });
      appMock.findOneFull.mockResolvedValue({
        ...item("t1", "SIGNED"),
        revokedAt: null,
      });
    });

    it("sem dono: 404 e nenhuma ação roda", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);

      await expect(
        service.verifyIdentity(ACCOUNT, "x", { document: "1", birthDate: "2" }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.sign(ACCOUNT, "x", {} as never),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.revoke(ACCOUNT, "x")).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service.pdf(ACCOUNT, "x")).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(service.revocationPdf(ACCOUNT, "x")).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(signMock.verifyIdentity).not.toHaveBeenCalled();
      expect(signMock.signClient).not.toHaveBeenCalled();
      expect(documentMock.revokeByClient).not.toHaveBeenCalled();
      expect(pdfMock.downloadForAccount).not.toHaveBeenCalled();
      expect(pdfMock.downloadRevocationForAccount).not.toHaveBeenCalled();
    });

    it("confere a identidade com o ator da conta e a empresa do documento", async () => {
      signMock.verifyIdentity.mockResolvedValue({ ok: true });
      const dto = { document: "123", birthDate: "1990-01-01" };

      await expect(service.verifyIdentity(ACCOUNT, "t1", dto)).resolves.toEqual(
        { ok: true },
      );
      expect(prismaMock.termDocument.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { ...OWNER, id: "t1" } }),
      );
      expect(signMock.verifyIdentity).toHaveBeenCalledWith("t1", dto, {
        companyId: "company-a",
        userId: null,
        clientAccountId: ACCOUNT,
      });
    });

    it("assina pelo app (APP) e devolve o detalhe", async () => {
      signMock.signClient.mockResolvedValue("SIGNED");
      const dto = { cpf: "123" } as never;

      const result = await service.sign(ACCOUNT, "t1", dto, "1.1.1.1", "UA");

      expect(signMock.signClient).toHaveBeenCalledWith(
        "t1",
        dto,
        { companyId: "company-a", userId: null, clientAccountId: ACCOUNT },
        "APP",
        "1.1.1.1",
        "UA",
      );
      expect(result).toEqual(expect.objectContaining({ id: "t1" }));
    });

    it("guarda na conta a assinatura usada, para os próximos termos", async () => {
      signMock.signClient.mockResolvedValue("SIGNED");
      const dto = {
        image: "data:image/png;base64,AA",
        style: "TYPED",
      } as never;

      await service.sign(ACCOUNT, "t1", dto);

      expect(signatureMock.remember).toHaveBeenCalledWith(
        ACCOUNT,
        "data:image/png;base64,AA",
        "TYPED",
      );
    });

    it("assinatura recusada não é guardada", async () => {
      signMock.signClient.mockRejectedValue(new Error("recusada"));
      const dto = { image: "data:image/png;base64,AA" } as never;

      await expect(service.sign(ACCOUNT, "t1", dto)).rejects.toThrow();
      expect(signatureMock.remember).not.toHaveBeenCalled();
    });

    it("falha ao guardar não desfaz o termo assinado", async () => {
      signMock.signClient.mockResolvedValue("SIGNED");
      signatureMock.remember.mockRejectedValue(new Error("banco"));
      const dto = { image: "data:image/png;base64,AA" } as never;

      await expect(service.sign(ACCOUNT, "t1", dto)).resolves.toEqual(
        expect.objectContaining({ id: "t1" }),
      );
    });

    it("revoga pela conta e devolve o detalhe", async () => {
      documentMock.revokeByClient.mockResolvedValue(undefined);

      await service.revoke(ACCOUNT, "t1", "1.1.1.1");

      expect(documentMock.revokeByClient).toHaveBeenCalledWith(
        "t1",
        { companyId: "company-a", clientAccountId: ACCOUNT },
        "1.1.1.1",
      );
    });

    it("baixa o PDF pela conta", async () => {
      const bytes = Buffer.from("%PDF");
      pdfMock.downloadForAccount.mockResolvedValue(bytes);

      await expect(service.pdf(ACCOUNT, "t1", "1.1.1.1")).resolves.toBe(bytes);
      expect(pdfMock.downloadForAccount).toHaveBeenCalledWith(
        "t1",
        { companyId: "company-a", clientAccountId: ACCOUNT },
        "1.1.1.1",
      );
    });

    it("baixa o comprovante de revogação pela conta", async () => {
      const bytes = Buffer.from("%PDF");
      pdfMock.downloadRevocationForAccount.mockResolvedValue(bytes);

      await expect(
        service.revocationPdf(ACCOUNT, "t1", "1.1.1.1"),
      ).resolves.toBe(bytes);
      expect(pdfMock.downloadRevocationForAccount).toHaveBeenCalledWith(
        "t1",
        { companyId: "company-a", clientAccountId: ACCOUNT },
        "1.1.1.1",
      );
    });
  });
});
