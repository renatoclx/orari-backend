import { BadRequestException, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import type { PrismaService } from "../../prisma/prisma.service";
import type { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { TermAppService } from "./term-app.service";
import type { TermSignService } from "./term-sign.service";

const user = {
  id: "user-1",
  companyId: "company-1",
  type: "PROFESSIONAL",
} as AuthenticatedUser;

const content = {
  body: { type: "doc", content: [] },
  checkItems: [{ key: "a", label: "Li e concordo" }],
  client: { name: "Maria Congelada", document: "1", birthDate: "2000-01-01" },
  professional: { name: "Camila", registration: null },
};

const row = (over: Record<string, unknown> = {}) => ({
  id: "doc-1",
  title: "Termo de uso de imagem",
  subtitle: "Sub",
  status: "AWAITING_BOTH",
  sentAt: new Date("2026-12-10T10:00:00Z"),
  pdfGeneratedAt: null,
  professionalId: "pro-1",
  content: "cifrado",
  client: { id: "c1", name: "Maria Atual" },
  company: { fantasyName: "Studio Aurora", corporateReason: "Aurora LTDA" },
  signatures: [],
  ...over,
});

describe("TermAppService", () => {
  const prismaMock = {
    termDocument: { findMany: vi.fn(), findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  };
  const cryptoMock = { decrypt: vi.fn() };
  const signMock = { signAsProfessional: vi.fn() };
  const service = new TermAppService(
    prismaMock as unknown as PrismaService,
    cryptoMock as unknown as AnamnesisCryptoService,
    signMock as unknown as TermSignService,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    cryptoMock.decrypt.mockReturnValue(JSON.stringify(content));
    prismaMock.user.findUnique.mockResolvedValue({ peopleId: "pro-1" });
    prismaMock.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn({}),
    );
  });

  describe("findPendingOfProfessional", () => {
    it("filtra por empresa, profissional do vínculo e só os pendentes, do mais novo ao mais antigo", async () => {
      prismaMock.termDocument.findMany.mockResolvedValue([row()]);

      const result = await service.findPendingOfProfessional(user, "pro-1");

      expect(prismaMock.termDocument.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            companyId: "company-1",
            professionalId: "pro-1",
            status: { in: ["AWAITING_BOTH", "AWAITING_PROFESSIONAL"] },
          },
          orderBy: [{ sentAt: "desc" }, { id: "asc" }],
        }),
      );
      expect(result).toEqual({
        items: [
          {
            id: "doc-1",
            title: "Termo de uso de imagem",
            status: "AWAITING_BOTH",
            sentAt: new Date("2026-12-10T10:00:00Z"),
            clientName: "Maria Congelada",
            placeName: "Studio Aurora",
            pdfReady: false,
          },
        ],
      });
    });
  });

  describe("findOneOfProfessional", () => {
    it("devolve o detalhe com canSign true para o profissional do termo", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(row());

      const detail = await service.findOneOfProfessional(
        "doc-1",
        user,
        "pro-1",
      );

      expect(prismaMock.termDocument.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: "doc-1",
            companyId: "company-1",
            professionalId: "pro-1",
          },
        }),
      );
      expect(detail).toMatchObject({
        id: "doc-1",
        subtitle: "Sub",
        body: content.body,
        checkItems: content.checkItems,
        clientChecked: null,
        canSign: true,
        cancelled: false,
      });
    });

    it("termo de outro profissional (não achado pelo filtro) é 404", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(null);
      await expect(
        service.findOneOfProfessional("doc-9", user, "pro-1"),
      ).rejects.toThrow(NotFoundException);
    });

    it("cancelado: cancelled true e canSign false", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ status: "CANCELLED" }),
      );
      const detail = await service.findOneOfProfessional(
        "doc-1",
        user,
        "pro-1",
      );
      expect(detail.cancelled).toBe(true);
      expect(detail.canSign).toBe(false);
    });

    it("lista os itens marcados pelo cliente quando ele já assinou", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({
          status: "AWAITING_PROFESSIONAL",
          signatures: [{ role: "CLIENT", checkedItems: ["a"] }],
        }),
      );
      const detail = await service.findOneOfProfessional(
        "doc-1",
        user,
        "pro-1",
      );
      expect(detail.clientChecked).toEqual(["a"]);
      expect(detail.canSign).toBe(true);
    });
  });

  describe("signAsProfessional", () => {
    it("assina com o método APP e devolve o detalhe", async () => {
      prismaMock.termDocument.findFirst.mockResolvedValue(
        row({ status: "SIGNED" }),
      );

      const detail = await service.signAsProfessional(
        "doc-1",
        user,
        "pro-1",
        "1.2.3.4",
        "agent",
      );

      expect(signMock.signAsProfessional).toHaveBeenCalledWith(
        {},
        "doc-1",
        user,
        "1.2.3.4",
        "agent",
        "APP",
      );
      expect(detail.status).toBe("SIGNED");
    });

    it("sem assinatura salva repassa o 400 do serviço de assinatura", async () => {
      signMock.signAsProfessional.mockRejectedValue(
        new BadRequestException("Cadastre sua assinatura antes de assinar"),
      );
      await expect(
        service.signAsProfessional("doc-1", user, "pro-1"),
      ).rejects.toThrow("Cadastre sua assinatura antes de assinar");
    });
  });
});
