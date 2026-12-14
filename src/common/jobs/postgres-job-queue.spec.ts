import { describe, expect, it, vi } from "vitest";
import { PostgresJobQueue } from "./postgres-job-queue";

describe("PostgresJobQueue", () => {
  it("grava a tarefa como PENDING usando o prisma quando não há transação", async () => {
    const prisma = { backgroundJob: { create: vi.fn() } };
    const queue = new PostgresJobQueue(prisma as never);

    await queue.enqueue("term.generate-pdf", { id: "1" });

    expect(prisma.backgroundJob.create).toHaveBeenCalledWith({
      data: {
        type: "term.generate-pdf",
        payload: { id: "1" },
        status: "PENDING",
      },
    });
  });

  it("usa a transação informada, para a tarefa nascer junto com o dado", async () => {
    const prisma = { backgroundJob: { create: vi.fn() } };
    const tx = { backgroundJob: { create: vi.fn() } };
    const queue = new PostgresJobQueue(prisma as never);

    await queue.enqueue("t", { a: 1 }, tx as never);

    expect(tx.backgroundJob.create).toHaveBeenCalledWith({
      data: { type: "t", payload: { a: 1 }, status: "PENDING" },
    });
    expect(prisma.backgroundJob.create).not.toHaveBeenCalled();
  });
});
