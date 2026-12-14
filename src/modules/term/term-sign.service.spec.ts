import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminUser,
  COMPANY_ID,
} from "../../../test/fixtures/authenticated-users";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { AuditService } from "../audit/audit.service";
import { TermSignService } from "./term-sign.service";

const crypto = new AnamnesisCryptoService({
  getOrThrow: () => "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
} as unknown as ConfigService);

const MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG = `data:image/png;base64,${Buffer.concat([MAGIC, Buffer.alloc(64)]).toString("base64")}`;

// Transação e prisma fora dela: a conferência do cliente grava fora da transação.
const tx = {
  termDocument: {
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    findUnique: vi.fn(),
  },
  user: { findUnique: vi.fn() },
  people: { findUnique: vi.fn() },
  termSignature: { create: vi.fn() },
};
const prismaMock = {
  $transaction: vi.fn(),
  termDocument: { findFirst: vi.fn(), update: vi.fn() },
};
const auditMock = { record: vi.fn() };
const queueMock = { enqueue: vi.fn() };

async function buildService(): Promise<TermSignService> {
  const module = await Test.createTestingModule({
    providers: [
      TermSignService,
      { provide: AuditService, useValue: auditMock },
      { provide: JOB_QUEUE, useValue: queueMock },
      { provide: PrismaService, useValue: prismaMock },
      { provide: AnamnesisCryptoService, useValue: crypto },
    ],
  }).compile();
  return module.get(TermSignService);
}

const statusOf = (error: unknown) =>
  (error as { getStatus(): number }).getStatus();

// Forma gravada na n-ésima assinatura criada no teste.
const createdStyle = (call: number) =>
  (
    tx.termSignature.create.mock.calls[call][0] as {
      data: { style: string };
    }
  ).data.style;

describe("TermSignService.signAsProfessional", () => {
  let service: TermSignService;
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
    tx.people.findUnique.mockResolvedValue({
      signatureImage: "v1:cifrada",
      signatureStyle: "DRAWN",
    });
    service = await buildService();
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
        style: "DRAWN",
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

  it("usa a forma da assinatura salva; sem forma registrada, DRAWN", async () => {
    tx.people.findUnique.mockResolvedValue({
      signatureImage: "v1:cifrada",
      signatureStyle: "TYPED",
    });
    await sign();
    expect(createdStyle(0)).toBe("TYPED");

    tx.termDocument.findFirst.mockResolvedValue(doc("AWAITING_BOTH"));
    tx.people.findUnique.mockResolvedValue({
      signatureImage: "v1:cifrada",
      signatureStyle: null,
    });
    await sign();
    expect(createdStyle(1)).toBe("DRAWN");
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

  it("usuário que não é o profissional do termo (secretária): 403", async () => {
    tx.user.findUnique.mockResolvedValue({ peopleId: "outro" });
    await expect(sign()).rejects.toThrow(
      new ForbiddenException("Só o profissional responsável assina este termo"),
    );
    tx.user.findUnique.mockResolvedValue({ peopleId: null });
    await expect(sign()).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.termSignature.create).not.toHaveBeenCalled();
    expect(tx.termDocument.updateMany).not.toHaveBeenCalled();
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

  it("corrida: o cliente assinou no meio; relê e termina SIGNED com uma tarefa de PDF", async () => {
    tx.termDocument.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    tx.termDocument.findUnique.mockResolvedValue({
      status: "AWAITING_PROFESSIONAL",
    });

    await expect(sign()).resolves.toBe("SIGNED");
    expect(tx.termDocument.updateMany).toHaveBeenLastCalledWith({
      where: { id: "doc-1", status: "AWAITING_PROFESSIONAL" },
      data: { status: "SIGNED" },
    });
    expect(queueMock.enqueue).toHaveBeenCalledTimes(1);
    expect(tx.termSignature.create).toHaveBeenCalledTimes(1);
  });

  it("situação mudou de novo na segunda tentativa: 409 sem gravar", async () => {
    tx.termDocument.updateMany.mockResolvedValue({ count: 0 });
    tx.termDocument.findUnique.mockResolvedValue({ status: "AWAITING_BOTH" });
    await expect(sign()).rejects.toThrow(
      new ConflictException("Este termo não aceita mais esta assinatura"),
    );
    expect(tx.termDocument.updateMany).toHaveBeenCalledTimes(2);
    expect(tx.termSignature.create).not.toHaveBeenCalled();
    expect(queueMock.enqueue).not.toHaveBeenCalled();
  });

  it("relê e o termo foi cancelado no meio: 409", async () => {
    tx.termDocument.updateMany.mockResolvedValue({ count: 0 });
    tx.termDocument.findUnique.mockResolvedValue({ status: "CANCELLED" });
    await expect(sign()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.termSignature.create).not.toHaveBeenCalled();
  });
});

describe("TermSignService.signInPerson", () => {
  let service: TermSignService;
  const NOW = new Date("2026-12-14T12:00:00Z");
  const frozen = {
    body: { type: "doc", content: [] },
    checkItems: [
      { key: "imagem", label: "Autorizo o uso das minhas imagens" },
      { key: "contato", label: "Aceito receber mensagens" },
    ],
    fieldValues: {},
    client: {
      name: "Maria Souza",
      document: "12345678901",
      birthDate: "1990-05-17",
    },
    professional: { name: "Dra. Ana", registration: null },
  };
  const stored = (over: Record<string, unknown> = {}) => ({
    id: "doc-1",
    status: "AWAITING_CLIENT",
    clientId: "client-1",
    content: crypto.encrypt(JSON.stringify(frozen)),
    clientAttempts: 0,
    clientLockedUntil: null as Date | null,
    ...over,
  });
  const input = (over: Record<string, unknown> = {}) => ({
    document: "12345678901",
    birthDate: "1990-05-17",
    image: PNG,
    checkedItems: ["imagem"],
    ...over,
  });
  const sign = (over: Record<string, unknown> = {}) =>
    service.signInPerson("doc-1", input(over), adminUser, "10.0.0.2", "Tablet");

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    prismaMock.$transaction.mockImplementation((fn: (t: unknown) => unknown) =>
      fn(tx),
    );
    prismaMock.termDocument.findFirst.mockResolvedValue(stored());
    prismaMock.termDocument.update.mockResolvedValue({ clientAttempts: 1 });
    tx.termDocument.updateMany.mockResolvedValue({ count: 1 });
    service = await buildService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("dados conferem: grava IN_PERSON cifrado, itens marcados, aparelho e usuário do painel", async () => {
    await expect(sign()).resolves.toBe("SIGNED");

    expect(prismaMock.termDocument.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "doc-1", companyId: COMPANY_ID },
      }),
    );
    const { data } = tx.termSignature.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(data).toMatchObject({
      documentId: "doc-1",
      role: "CLIENT",
      method: "IN_PERSON",
      style: "DRAWN",
      ip: "10.0.0.2",
      userAgent: "Tablet",
      panelUserId: adminUser.id,
      checkedItems: ["imagem"],
    });
    // A imagem é guardada cifrada, nunca o PNG puro.
    expect(data.image).not.toBe(PNG);
    expect(crypto.decrypt(data.image as string)).toBe(PNG);
    expect(tx.termDocument.updateMany).toHaveBeenCalledWith({
      where: { id: "doc-1", status: "AWAITING_CLIENT" },
      data: { status: "SIGNED" },
    });
    expect(queueMock.enqueue).toHaveBeenCalledWith(
      "term.generate-pdf",
      { documentId: "doc-1" },
      tx,
    );
    expect(auditMock.record).toHaveBeenCalledWith(
      {
        companyId: COMPANY_ID,
        userId: adminUser.id,
        action: "TERM_SIGNED",
        entityType: "TERM",
        entityId: "doc-1",
        clientId: "client-1",
        ip: "10.0.0.2",
      },
      tx,
    );
    // Sem erros anteriores, não há tentativa a zerar.
    expect(prismaMock.termDocument.update).not.toHaveBeenCalled();
  });

  it("grava a forma informada pelo cliente (digitada)", async () => {
    await sign({ style: "TYPED" });
    expect(createdStyle(0)).toBe("TYPED");
  });

  it("cliente assina primeiro: aguarda o profissional, sem tarefa de PDF", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      stored({ status: "AWAITING_BOTH" }),
    );
    await expect(sign({ checkedItems: [] })).resolves.toBe(
      "AWAITING_PROFESSIONAL",
    );
    expect(tx.termSignature.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ checkedItems: [] }) as unknown,
    });
    expect(queueMock.enqueue).not.toHaveBeenCalled();
  });

  it("cadastro mudou depois do envio: confere com os dados congelados no termo", async () => {
    // O serviço nem consulta o cadastro atual (prismaMock não tem `people`).
    await expect(sign()).resolves.toBe("SIGNED");

    // O CPF "corrigido" no cadastro não vale: só o do envio.
    await expect(sign({ document: "98765432100" })).rejects.toThrow(
      new BadRequestException("Dados não conferem"),
    );
    expect(tx.termSignature.create).toHaveBeenCalledTimes(1);
  });

  it("CPF congelado com pontuação confere pelos dígitos", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      stored({
        content: crypto.encrypt(
          JSON.stringify({
            ...frozen,
            client: { ...frozen.client, document: "123.456.789-01" },
          }),
        ),
      }),
    );
    await expect(sign()).resolves.toBe("SIGNED");
  });

  it("dados não conferem: soma uma tentativa fora da transação e responde 400", async () => {
    await expect(sign({ birthDate: "1990-05-18" })).rejects.toThrow(
      new BadRequestException("Dados não conferem"),
    );
    // Gravado pelo prisma, não pela transação que falha junto com a resposta.
    expect(prismaMock.termDocument.update).toHaveBeenCalledWith({
      where: { id: "doc-1" },
      data: { clientAttempts: { increment: 1 } },
      select: { clientAttempts: true },
    });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(tx.termSignature.create).not.toHaveBeenCalled();
  });

  it("terceiro erro seguido: bloqueia por 15 minutos e zera as tentativas", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      stored({ clientAttempts: 2 }),
    );
    prismaMock.termDocument.update.mockResolvedValueOnce({ clientAttempts: 3 });

    await expect(sign({ document: "00000000000" })).rejects.toThrow(
      new BadRequestException("Dados não conferem"),
    );
    expect(prismaMock.termDocument.update).toHaveBeenLastCalledWith({
      where: { id: "doc-1" },
      data: {
        clientAttempts: 0,
        clientLockedUntil: new Date(NOW.getTime() + 15 * 60 * 1000),
      },
    });
  });

  it("bloqueado: 429, mesmo com os dados certos, sem gravar nada", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      stored({ clientLockedUntil: new Date(NOW.getTime() + 60_000) }),
    );
    const error = await sign().catch((e: unknown) => e);
    expect(error).toMatchObject({
      message: "Muitas tentativas. Tente de novo em 15 minutos",
    });
    expect(statusOf(error)).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(prismaMock.termDocument.update).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("sequência: três erros bloqueiam e a quarta tentativa, mesmo certa, dá 429", async () => {
    // Banco em memória: o que o update grava, o próximo findFirst lê.
    const row = stored();
    prismaMock.termDocument.findFirst.mockImplementation(() =>
      Promise.resolve({ ...row }),
    );
    prismaMock.termDocument.update.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) => {
        const attempts = data.clientAttempts as number | { increment: number };
        row.clientAttempts =
          typeof attempts === "number"
            ? attempts
            : row.clientAttempts + attempts.increment;
        if ("clientLockedUntil" in data) {
          row.clientLockedUntil = data.clientLockedUntil as Date | null;
        }
        return Promise.resolve({ clientAttempts: row.clientAttempts });
      },
    );

    for (let i = 0; i < 3; i++) {
      const error = await sign({ document: "00000000000" }).catch(
        (e: unknown) => e,
      );
      expect(error).toEqual(new BadRequestException("Dados não conferem"));
    }
    const fourth = await sign().catch((e: unknown) => e);
    expect(statusOf(fourth)).toBe(429);
    expect(tx.termSignature.create).not.toHaveBeenCalled();

    // Passados os 15 minutos, os dados certos assinam.
    vi.setSystemTime(new Date(NOW.getTime() + 15 * 60 * 1000 + 1));
    await expect(sign()).resolves.toBe("SIGNED");
    expect(row.clientLockedUntil).toBeNull();
  });

  it("dados conferem depois de erros: zera tentativas e bloqueio vencido", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      stored({
        clientAttempts: 2,
        clientLockedUntil: new Date(NOW.getTime() - 1),
      }),
    );
    await expect(sign()).resolves.toBe("SIGNED");
    expect(prismaMock.termDocument.update).toHaveBeenCalledWith({
      where: { id: "doc-1" },
      data: { clientAttempts: 0, clientLockedUntil: null },
    });
  });

  it("item marcado que não existe no termo: 400 sem assinar", async () => {
    await expect(sign({ checkedItems: ["imagem", "outro"] })).rejects.toThrow(
      new BadRequestException("Item marcado não existe neste termo"),
    );
    expect(tx.termSignature.create).not.toHaveBeenCalled();
  });

  it("itens repetidos ficam uma vez, na ordem do termo", async () => {
    await sign({ checkedItems: ["contato", "imagem", "contato"] });
    expect(tx.termSignature.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        checkedItems: ["imagem", "contato"],
      }) as unknown,
    });
  });

  it("assinatura que não é PNG: 400", async () => {
    await expect(
      sign({ image: "data:image/jpeg;base64,AAAA" }),
    ).rejects.toThrow(new BadRequestException("Assinatura inválida"));
    expect(tx.termSignature.create).not.toHaveBeenCalled();
  });

  it("termo que não aguarda o cliente: 409 sem contar tentativa", async () => {
    for (const status of ["AWAITING_PROFESSIONAL", "SIGNED", "CANCELLED"]) {
      prismaMock.termDocument.findFirst.mockResolvedValue(stored({ status }));
      await expect(sign({ document: "00000000000" })).rejects.toBeInstanceOf(
        ConflictException,
      );
    }
    expect(prismaMock.termDocument.update).not.toHaveBeenCalled();
    expect(tx.termSignature.create).not.toHaveBeenCalled();
  });

  it("termo de outra empresa: 404", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(null);
    await expect(sign()).rejects.toThrow(
      new NotFoundException("Termo não encontrado"),
    );
  });

  it("corrida: o profissional assinou no meio; relê AWAITING_CLIENT, vira SIGNED e enfileira uma vez", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      stored({ status: "AWAITING_BOTH" }),
    );
    tx.termDocument.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    tx.termDocument.findUnique.mockResolvedValue({ status: "AWAITING_CLIENT" });

    await expect(sign()).resolves.toBe("SIGNED");
    expect(tx.termDocument.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: "doc-1", status: "AWAITING_BOTH" },
      data: { status: "AWAITING_PROFESSIONAL" },
    });
    expect(tx.termDocument.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: "doc-1", status: "AWAITING_CLIENT" },
      data: { status: "SIGNED" },
    });
    expect(queueMock.enqueue).toHaveBeenCalledTimes(1);
    expect(tx.termSignature.create).toHaveBeenCalledTimes(1);
  });

  it("corrida: outra assinatura do cliente venceu; relê e responde 409", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      stored({ status: "AWAITING_BOTH" }),
    );
    tx.termDocument.updateMany.mockResolvedValue({ count: 0 });
    tx.termDocument.findUnique.mockResolvedValue({
      status: "AWAITING_PROFESSIONAL",
    });
    await expect(sign()).rejects.toBeInstanceOf(ConflictException);
    expect(tx.termSignature.create).not.toHaveBeenCalled();
    expect(queueMock.enqueue).not.toHaveBeenCalled();
  });
});
