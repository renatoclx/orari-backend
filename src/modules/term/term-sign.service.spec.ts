import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminUser,
  COMPANY_ID,
} from "../../../test/fixtures/authenticated-users";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import { AuditService } from "../audit/audit.service";
import { TermSignService } from "./term-sign.service";

describe("TermSignService.signAsProfessional", () => {
  let service: TermSignService;
  const tx = {
    termDocument: { findFirst: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    people: { findUnique: vi.fn() },
    termSignature: { create: vi.fn() },
  };
  const auditMock = { record: vi.fn() };
  const queueMock = { enqueue: vi.fn() };
  const doc = (status: string) => ({
    id: "doc-1",
    status,
    professionalId: "prof-1",
    clientId: "client-1",
  });
  const sign = () =>
    service.signAsProfessional(
      tx as never,
      "doc-1",
      adminUser,
      "10.0.0.1",
      "Mozilla",
    );

  beforeEach(async () => {
    vi.resetAllMocks();
    tx.termDocument.findFirst.mockResolvedValue(doc("AWAITING_BOTH"));
    tx.termDocument.updateMany.mockResolvedValue({ count: 1 });
    tx.user.findUnique.mockResolvedValue({ peopleId: "prof-1" });
    tx.people.findUnique.mockResolvedValue({ signatureImage: "v1:cifrada" });
    const module = await Test.createTestingModule({
      providers: [
        TermSignService,
        { provide: AuditService, useValue: auditMock },
        { provide: JOB_QUEUE, useValue: queueMock },
      ],
    }).compile();
    service = module.get(TermSignService);
  });

  it("assina com a assinatura salva, grava o método PANEL e audita", async () => {
    const status = await sign();

    expect(status).toBe("AWAITING_CLIENT");
    expect(tx.termDocument.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "doc-1", companyId: COMPANY_ID },
      }),
    );
    expect(tx.termSignature.create).toHaveBeenCalledWith({
      data: {
        documentId: "doc-1",
        role: "PROFESSIONAL",
        method: "PANEL",
        image: "v1:cifrada",
        ip: "10.0.0.1",
        userAgent: "Mozilla",
        panelUserId: adminUser.id,
      },
    });
    expect(tx.termDocument.updateMany).toHaveBeenCalledWith({
      where: { id: "doc-1", status: "AWAITING_BOTH" },
      data: { status: "AWAITING_CLIENT" },
    });
    expect(auditMock.record).toHaveBeenCalledWith(
      {
        companyId: COMPANY_ID,
        userId: adminUser.id,
        action: "TERM_SIGNED",
        entityType: "TERM",
        entityId: "doc-1",
        clientId: "client-1",
        ip: "10.0.0.1",
      },
      tx,
    );
    expect(queueMock.enqueue).not.toHaveBeenCalled();
  });

  it("cliente já assinou: vira SIGNED e cria uma tarefa de PDF na transação", async () => {
    tx.termDocument.findFirst.mockResolvedValue(doc("AWAITING_PROFESSIONAL"));

    await expect(sign()).resolves.toBe("SIGNED");
    expect(queueMock.enqueue).toHaveBeenCalledWith(
      "term.generate-pdf",
      { documentId: "doc-1" },
      tx,
    );
  });

  it("usuário que não é o profissional do termo: 403", async () => {
    tx.user.findUnique.mockResolvedValue({ peopleId: "outro" });
    await expect(sign()).rejects.toThrow(
      new ForbiddenException("Só o profissional responsável assina este termo"),
    );
    tx.user.findUnique.mockResolvedValue({ peopleId: null });
    await expect(sign()).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.termSignature.create).not.toHaveBeenCalled();
  });

  it("sem assinatura salva: 400", async () => {
    tx.people.findUnique.mockResolvedValue({ signatureImage: null });
    await expect(sign()).rejects.toThrow(
      new BadRequestException("Cadastre sua assinatura antes de assinar"),
    );
  });

  it("termo já assinado pelo profissional ou cancelado: 409 sem gravar", async () => {
    tx.termDocument.findFirst.mockResolvedValue(doc("AWAITING_CLIENT"));
    await expect(sign()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.termSignature.create).not.toHaveBeenCalled();
  });

  it("situação mudou entre a leitura e a gravação: 409", async () => {
    tx.termDocument.updateMany.mockResolvedValue({ count: 0 });
    await expect(sign()).rejects.toBeInstanceOf(ConflictException);
    expect(queueMock.enqueue).not.toHaveBeenCalled();
  });
});
