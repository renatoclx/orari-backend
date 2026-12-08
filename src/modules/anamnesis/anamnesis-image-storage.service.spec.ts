import { ConfigService } from "@nestjs/config";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnamnesisCryptoService } from "./anamnesis-crypto.service";
import { AnamnesisImageStorage } from "./anamnesis-image-storage.service";

const ID = "3f2b8c1e-1d2a-4b5c-9e8f-0a1b2c3d4e5f";
const photo = Buffer.from("conteudo-da-foto-original");
const thumb = Buffer.from("conteudo-da-miniatura");

describe("AnamnesisImageStorage", () => {
  const previous = process.env.UPLOADS_DIR;
  let root: string;
  let storage: AnamnesisImageStorage;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "orari-anamnesis-img-"));
    process.env.UPLOADS_DIR = root;
    const crypto = new AnamnesisCryptoService({
      getOrThrow: () => randomBytes(32).toString("base64"),
    } as unknown as ConfigService);
    storage = new AnamnesisImageStorage(crypto);
  });

  afterEach(async () => {
    process.env.UPLOADS_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });

  it("grava cifrado: o arquivo no disco não contém os bytes originais", async () => {
    await storage.save(ID, "full", photo);
    const onDisk = await readFile(join(root, "anamnesis", `${ID}.bin`));
    expect(onDisk.includes(photo)).toBe(false);
  });

  it("read devolve o conteúdo original de cada versão", async () => {
    await storage.save(ID, "full", photo);
    await storage.save(ID, "thumb", thumb);
    expect(await storage.read(ID, "full")).toEqual(photo);
    expect(await storage.read(ID, "thumb")).toEqual(thumb);
  });

  it("read de id inexistente é null", async () => {
    expect(await storage.read(ID, "full")).toBeNull();
  });

  it("remove apaga foto e miniatura; sem arquivo não é erro", async () => {
    await storage.save(ID, "full", photo);
    await storage.save(ID, "thumb", thumb);
    await storage.remove(ID);
    expect(await readdir(join(root, "anamnesis"))).toEqual([]);
    await expect(storage.remove(ID)).resolves.toBeUndefined();
  });

  it("id fora do formato UUID é recusado", async () => {
    await expect(storage.save("../x", "full", photo)).rejects.toThrow();
    expect(await storage.read("../x", "full")).toBeNull();
  });
});
