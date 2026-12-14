import { ConfigService } from "@nestjs/config";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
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

  it("grava (via temporário) cifrado em terms/<id>.pdf.bin e lê de volta o original", async () => {
    const pdf = Buffer.from("%PDF-1.7 conteudo");

    await storage.commit(ID, await storage.saveTemp(ID, pdf));

    const onDisk = await readFile(join(dir, "terms", `${ID}.pdf.bin`));
    expect(onDisk.includes(pdf)).toBe(false);
    expect((await storage.read(ID))?.equals(pdf)).toBe(true);
  });

  it("saveTemp grava cifrado num .tmp único e commit o renomeia para o definitivo", async () => {
    const pdf = Buffer.from("%PDF-1.7 conteudo");

    const temp = await storage.saveTemp(ID, pdf);
    const other = await storage.saveTemp(ID, pdf);

    expect(temp).not.toBe(other);
    expect(await storage.read(ID)).toBeNull();
    expect((await readdir(join(dir, "terms"))).sort()).toEqual(
      [temp, other].sort(),
    );
    expect(temp).toMatch(new RegExp(`^${ID}\\.[0-9a-f]+\\.tmp$`));

    await storage.commit(ID, temp);
    expect((await storage.read(ID))?.equals(pdf)).toBe(true);
    expect(await readdir(join(dir, "terms"))).not.toContain(temp);
  });

  it("discard apaga o temporário e ignora um que não existe mais", async () => {
    const temp = await storage.saveTemp(ID, Buffer.from("a"));

    await storage.discard(temp);
    await storage.discard(temp);

    expect(await readdir(join(dir, "terms"))).toEqual([]);
  });

  it("commit e discard recusam nome de temporário fora do padrão", async () => {
    await expect(storage.commit(ID, "../x.tmp")).rejects.toThrow();
    await expect(storage.discard("../x.tmp")).rejects.toThrow();
    await expect(storage.saveTemp("../x", Buffer.from("a"))).rejects.toThrow();
  });

  it("arquivo ausente devolve null", async () => {
    expect(await storage.read(ID)).toBeNull();
  });

  it("id que não é UUID não toca o disco: saveTemp lança e read devolve null", async () => {
    await expect(storage.saveTemp("../x", Buffer.from("a"))).rejects.toThrow();
    expect(await storage.read("../x")).toBeNull();
  });
});
