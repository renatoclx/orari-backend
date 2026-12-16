import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  JobRunner,
  MAX_ATTEMPTS,
  RETRY_DELAYS_MS,
  RUNNING_LEASE_MS,
} from "./job-runner";

const NOW = new Date("2026-12-10T12:00:00Z");

function setup(rows: unknown[]) {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue(rows),
    backgroundJob: { updateMany: vi.fn(), update: vi.fn() },
  };
  const prisma = {
    $transaction: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    backgroundJob: { update: vi.fn() },
  };
  return { tx, prisma, runner: new JobRunner(prisma as never) };
}

const job = (over: Record<string, unknown> = {}) => ({
  id: "j1",
  type: "x",
  payload: { a: 1 },
  attempts: 0,
  status: "PENDING",
  ...over,
});

describe("JobRunner", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reserva com SKIP LOCKED, marca RUNNING, executa e marca DONE", async () => {
    const { tx, prisma, runner } = setup([job()]);
    const handle = vi.fn().mockResolvedValue(undefined);
    runner.register({ type: "x", handle });

    const count = await runner.runDue(NOW);

    expect(count).toBe(1);
    const sql = (tx.$queryRaw.mock.calls[0][0] as string[]).join(" ");
    expect(sql).toContain("FOR UPDATE SKIP LOCKED");
    expect(sql).toContain("LIMIT");
    expect(tx.$queryRaw.mock.calls[0]).toContain(10);
    expect(tx.backgroundJob.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["j1"] } },
      // updatedAt explícito: é dele que a reserva (lease) depende.
      data: { status: "RUNNING", updatedAt: NOW },
    });
    expect(handle).toHaveBeenCalledWith({ a: 1 });
    expect(prisma.backgroundJob.update).toHaveBeenCalledWith({
      where: { id: "j1" },
      data: { status: "DONE" },
    });
  });

  it("sem tarefas devidas não reserva nada", async () => {
    const { tx, runner } = setup([]);
    expect(await runner.runDue(NOW)).toBe(0);
    expect(tx.backgroundJob.updateMany).not.toHaveBeenCalled();
  });

  it("falha do tratador reagenda com espera e guarda o erro", async () => {
    const { prisma, runner } = setup([job({ attempts: 1 })]);
    runner.register({
      type: "x",
      handle: vi.fn().mockRejectedValue(new Error("boom")),
    });

    await runner.runDue(NOW);

    expect(prisma.backgroundJob.update).toHaveBeenCalledWith({
      where: { id: "j1" },
      data: {
        attempts: 2,
        status: "PENDING",
        runAt: new Date(NOW.getTime() + RETRY_DELAYS_MS[1]),
        lastError: "boom",
      },
    });
  });

  it("na quinta falha a tarefa vira FAILED", async () => {
    const { prisma, runner } = setup([job({ attempts: MAX_ATTEMPTS - 1 })]);
    runner.register({
      type: "x",
      handle: vi.fn().mockRejectedValue(new Error("boom")),
    });

    await runner.runDue(NOW);

    expect(prisma.backgroundJob.update).toHaveBeenCalledWith({
      where: { id: "j1" },
      data: { attempts: MAX_ATTEMPTS, status: "FAILED", lastError: "boom" },
    });
  });

  it("tipo sem tratador vira FAILED", async () => {
    const { prisma, runner } = setup([job({ type: "y" })]);

    await runner.runDue(NOW);

    expect(prisma.backgroundJob.update).toHaveBeenCalledWith({
      where: { id: "j1" },
      data: { status: "FAILED", lastError: "Sem tratador para y" },
    });
  });

  it("tarefa que chega a FAILED depois de falhar é registrada como erro", async () => {
    const logged = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const { runner } = setup([job({ attempts: MAX_ATTEMPTS - 1 })]);
    runner.register({
      type: "x",
      handle: vi.fn().mockRejectedValue(new Error("boom")),
    });

    await runner.runDue(NOW);

    expect(logged).toHaveBeenCalledWith(
      "Tarefa x (j1) desistiu após 5 tentativas: boom",
    );
  });

  it("falha que ainda será tentada de novo não registra desistência", async () => {
    const logged = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const { runner } = setup([job({ attempts: 1 })]);
    runner.register({
      type: "x",
      handle: vi.fn().mockRejectedValue(new Error("boom")),
    });

    await runner.runDue(NOW);

    expect(logged).not.toHaveBeenCalledWith(
      expect.stringContaining("desistiu"),
    );
  });

  it("retomada que chega a FAILED é registrada como erro", async () => {
    const logged = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const { runner } = setup([
      job({ status: "RUNNING", attempts: MAX_ATTEMPTS - 1 }),
    ]);

    await runner.runDue(NOW);

    expect(logged).toHaveBeenCalledWith(
      "Tarefa x (j1) desistiu após 5 tentativas: Tempo esgotado",
    );
  });

  it("tipo sem tratador é registrado como aviso", async () => {
    const warned = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    const { runner } = setup([job({ type: "y" })]);

    await runner.runDue(NOW);

    expect(warned).toHaveBeenCalledWith("Tarefa y (j1) sem tratador");
  });

  it("o cron chama runDue e registra o erro sem lançar", async () => {
    const logged = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const { runner } = setup([]);
    vi.spyOn(runner, "runDue").mockRejectedValue(new Error("db"));

    await expect(runner.handleCron()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
  });

  it("a reserva também pega RUNNING com a reserva vencida", async () => {
    const { tx, runner } = setup([]);
    await runner.runDue(NOW);
    const sql = (tx.$queryRaw.mock.calls[0][0] as string[]).join(" ");
    expect(sql).toContain("status = 'RUNNING'");
    expect(sql).toContain('"updatedAt" <');
    expect(tx.$queryRaw.mock.calls[0]).toContainEqual(
      new Date(NOW.getTime() - RUNNING_LEASE_MS),
    );
  });

  it("retomar conta uma tentativa e executa a tarefa", async () => {
    const { tx, prisma, runner } = setup([
      job({ status: "RUNNING", attempts: 1 }),
    ]);
    const handle = vi.fn().mockResolvedValue(undefined);
    runner.register({ type: "x", handle });

    await runner.runDue(NOW);

    expect(tx.backgroundJob.update).toHaveBeenCalledWith({
      where: { id: "j1" },
      data: { attempts: 2, status: "RUNNING", updatedAt: NOW },
    });
    expect(handle).toHaveBeenCalled();
    expect(prisma.backgroundJob.update).toHaveBeenCalledWith({
      where: { id: "j1" },
      data: { status: "DONE" },
    });
  });

  it("retomada na quinta tentativa vira FAILED sem executar", async () => {
    const { tx, runner } = setup([
      job({ status: "RUNNING", attempts: MAX_ATTEMPTS - 1 }),
    ]);
    const handle = vi.fn();
    runner.register({ type: "x", handle });

    expect(await runner.runDue(NOW)).toBe(0);

    expect(tx.backgroundJob.update).toHaveBeenCalledWith({
      where: { id: "j1" },
      data: {
        attempts: MAX_ATTEMPTS,
        status: "FAILED",
        lastError: "Tempo esgotado",
      },
    });
    expect(handle).not.toHaveBeenCalled();
  });

  it("se a atualização da primeira falha, a segunda ainda roda", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { prisma, runner } = setup([job(), job({ id: "j2" })]);
    const handle = vi.fn().mockResolvedValue(undefined);
    runner.register({ type: "x", handle });
    prisma.backgroundJob.update.mockRejectedValueOnce(new Error("db"));

    await runner.runDue(NOW);

    expect(handle).toHaveBeenCalledTimes(2);
    expect(prisma.backgroundJob.update).toHaveBeenCalledWith({
      where: { id: "j2" },
      data: { status: "DONE" },
    });
  });
});
