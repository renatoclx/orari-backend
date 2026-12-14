import { ConfigService } from "@nestjs/config";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { TermFileStorage } from "./term-file-storage";

const crypto = new AnamnesisCryptoService({
  getOrThrow: () => "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
} as unknown as ConfigService);

const ID = "6f1c2b0e-8a41-4d55-9c1a-0a5b2f3d4e5f";

describe("TermFileStorage", () => {
  let dir: string;
  let storage: TermFileStorage;
  const previous = process.env.UPLOADS_DIR;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "terms-"));
    process.env.UPLOADS_DIR = dir;
    storage = new TermFileStorage(crypto);
  });
  afterEach(async () => {
    process.env.UPLOADS_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });

  it("grava cifrado em terms/<id>.pdf.bin e lê de volta o original", async () => {
    const pdf = Buffer.from("%PDF-1.7 conteudo");

    await storage.save(ID, pdf);

    const onDisk = await readFile(join(dir, "terms", `${ID}.pdf.bin`));
    expect(onDisk.includes(pdf)).toBe(false);
    expect((await storage.read(ID))?.equals(pdf)).toBe(true);
  });

  it("arquivo ausente devolve null", async () => {
    expect(await storage.read(ID)).toBeNull();
  });

  it("id que não é UUID não toca o disco: save lança e read devolve null", async () => {
    await expect(storage.save("../x", Buffer.from("a"))).rejects.toThrow();
    expect(await storage.read("../x")).toBeNull();
  });
});
