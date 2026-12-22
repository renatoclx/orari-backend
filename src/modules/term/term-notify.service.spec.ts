import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JobRunner } from "../../common/jobs/job-runner";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { NotificationDispatcher } from "../notification/notification-dispatcher.service";
import { ClientNotifierService } from "../portal/client-notifier.service";
import { TermNotifyService } from "./term-notify.service";

const crypto = new AnamnesisCryptoService({
  getOrThrow: () => "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
} as unknown as ConfigService);

const content = crypto.encrypt(
  JSON.stringify({
    body: { type: "doc", content: [] },
    checkItems: [],
    client: { name: "Maria Souza", document: "1", birthDate: "1990-01-01" },
    professional: { name: "Dra. Ana", registration: null },
  }),
);

const document = (over: Record<string, unknown> = {}) => ({
  id: "doc-1",
  companyId: "company-1",
  professionalId: "prof-1",
  status: "AWAITING_BOTH",
  title: "Termo de imagem",
  content,
  company: { fantasyName: "Clínica Aurora", corporateReason: "Aurora LTDA" },
  client: { clientAccountId: "account-1" },
  signatures: [] as { role: string }[],
  ...over,
});

describe("TermNotifyService", () => {
  let service: TermNotifyService;
  const prismaMock = {
    termDocument: { findFirst: vi.fn() },
    user: { findMany: vi.fn() },
    clientMessage: { findFirst: vi.fn() },
  };
  const clientNotifier = { notify: vi.fn() };
  const dispatcher = { notify: vi.fn() };
  const runner = { register: vi.fn() };

  beforeEach(async () => {
    vi.resetAllMocks();
    prismaMock.termDocument.findFirst.mockResolvedValue(document());
    prismaMock.user.findMany.mockResolvedValue([
      { id: "user-1", type: "PROFESSIONAL" },
    ]);
    prismaMock.clientMessage.findFirst.mockResolvedValue(null);
    const module = await Test.createTestingModule({
      providers: [
        TermNotifyService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AnamnesisCryptoService, useValue: crypto },
        { provide: ClientNotifierService, useValue: clientNotifier },
        { provide: NotificationDispatcher, useValue: dispatcher },
        { provide: JobRunner, useValue: runner },
      ],
    }).compile();
    service = module.get(TermNotifyService);
  });

  it("registra o tratador term.notify no executor de tarefas", () => {
    service.onModuleInit();
    expect(runner.register).toHaveBeenCalledWith(
      expect.objectContaining({ type: "term.notify" }),
    );
  });

  it("avisa o cliente e o profissional com os textos do plano", async () => {
    await service.notify("doc-1");

    expect(clientNotifier.notify).toHaveBeenCalledWith({
      accountId: "account-1",
      companyId: "company-1",
      kind: "TERM",
      title: "Novo documento para assinar",
      body: 'Clínica Aurora enviou "Termo de imagem".',
      url: "/app/menu/termos/doc-1",
    });
    expect(prismaMock.user.findMany).toHaveBeenCalledWith({
      where: { peopleId: "prof-1", companyId: "company-1", deletedAt: null },
      select: { id: true, type: true },
    });
    expect(dispatcher.notify).toHaveBeenCalledWith({
      companyId: "company-1",
      userIds: ["user-1"],
      category: "TERM",
      title: "Documento para assinar",
      body: '"Termo de imagem" de Maria Souza.',
      url: "/app/termos/doc-1",
      dedupeKey: "term:doc-1",
      push: {
        title: "Documento para assinar",
        body: "Você tem um documento para assinar.",
      },
    });
  });

  it("ADMIN vinculado ao profissional abre o painel; profissional abre o app", async () => {
    prismaMock.user.findMany.mockResolvedValue([
      { id: "admin-1", type: "ADMIN" },
      { id: "user-1", type: "PROFESSIONAL" },
    ]);
    await service.notify("doc-1");

    expect(dispatcher.notify).toHaveBeenCalledWith(
      expect.objectContaining({ userIds: ["admin-1"], url: "/termos/doc-1" }),
    );
    expect(dispatcher.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        userIds: ["user-1"],
        url: "/app/termos/doc-1",
      }),
    );
  });

  it("usa a razão social quando não há nome fantasia", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      document({
        company: { fantasyName: null, corporateReason: "Aurora LTDA" },
      }),
    );
    await service.notify("doc-1");
    expect(clientNotifier.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        body: 'Aurora LTDA enviou "Termo de imagem".',
      }),
    );
  });

  it("já assinado pelo profissional (Assinar e enviar): avisa só o cliente", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      document({
        status: "AWAITING_CLIENT",
        signatures: [{ role: "PROFESSIONAL" }],
      }),
    );
    await service.notify("doc-1");
    expect(clientNotifier.notify).toHaveBeenCalledTimes(1);
    expect(dispatcher.notify).not.toHaveBeenCalled();
  });

  it("termo cancelado ou inexistente: não avisa ninguém", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      document({ status: "CANCELLED" }),
    );
    await service.notify("doc-1");
    prismaMock.termDocument.findFirst.mockResolvedValue(null);
    await service.notify("doc-1");
    expect(clientNotifier.notify).not.toHaveBeenCalled();
    expect(dispatcher.notify).not.toHaveBeenCalled();
  });

  it("cliente sem conta no app: avisa só o profissional", async () => {
    prismaMock.termDocument.findFirst.mockResolvedValue(
      document({ client: { clientAccountId: null } }),
    );
    await service.notify("doc-1");
    expect(clientNotifier.notify).not.toHaveBeenCalled();
    expect(dispatcher.notify).toHaveBeenCalledTimes(1);
  });

  it("profissional sem usuário vinculado: avisa só o cliente", async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    await service.notify("doc-1");
    expect(clientNotifier.notify).toHaveBeenCalledTimes(1);
    expect(dispatcher.notify).not.toHaveBeenCalled();
  });

  it("rodar de novo não duplica o aviso do cliente", async () => {
    prismaMock.clientMessage.findFirst.mockResolvedValue({ id: "msg-1" });
    await service.notify("doc-1");
    expect(prismaMock.clientMessage.findFirst).toHaveBeenCalledWith({
      where: {
        clientAccountId: "account-1",
        kind: "TERM",
        url: "/app/menu/termos/doc-1",
      },
      select: { id: true },
    });
    expect(clientNotifier.notify).not.toHaveBeenCalled();
    // O do profissional se protege pelo dedupeKey, no despachante.
    expect(dispatcher.notify).toHaveBeenCalledTimes(1);
  });
});
