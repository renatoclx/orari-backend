import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnamnesisImageCleanupJob } from "./anamnesis-image-cleanup.job";

describe("AnamnesisImageCleanupJob", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("apaga as fotos pendentes há mais de 24 horas", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    const images = { purgePending: vi.fn().mockResolvedValue(2) };
    const job = new AnamnesisImageCleanupJob(images as never);

    await job.handle();

    expect(images.purgePending).toHaveBeenCalledWith(
      new Date("2026-12-08T12:00:00Z"),
    );
  });

  it("uma falha não derruba o processo", async () => {
    const logged = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const images = { purgePending: vi.fn().mockRejectedValue(new Error("x")) };
    const job = new AnamnesisImageCleanupJob(images as never);
    await expect(job.handle()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalled();
  });
});
