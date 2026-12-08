import { Injectable } from "@nestjs/common";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { uploadsRoot } from "../../common/storage/local-file-storage.service";
import { AnamnesisCryptoService } from "./anamnesis-crypto.service";

/** Versão do arquivo de uma foto: a foto inteira ou a miniatura quadrada. */
export type ImageVariant = "full" | "thumb";

// Pasta das fotos dentro de UPLOADS_DIR: entra no backup diário, mas o
// /uploads público não a entrega (ver uploadsGate).
const FOLDER = "anamnesis";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Arquivos das fotos da anamnese, cifrados com a chave da anamnese (dado de
 * saúde). O nome é o id da foto; o caminho só é montado com um UUID válido,
 * para que nenhum id chegue a outra pasta.
 */
@Injectable()
export class AnamnesisImageStorage {
  constructor(private readonly crypto: AnamnesisCryptoService) {}

  async save(
    id: string,
    variant: ImageVariant,
    content: Buffer,
  ): Promise<void> {
    const path = this.pathOf(id, variant);
    if (!path) {
      throw new Error("Id de foto inválido");
    }
    await mkdir(join(uploadsRoot(), FOLDER), { recursive: true });
    await writeFile(path, this.crypto.encryptBuffer(content));
  }

  /** Conteúdo original, ou null se o id é inválido ou o arquivo não existe. */
  async read(id: string, variant: ImageVariant): Promise<Buffer | null> {
    const path = this.pathOf(id, variant);
    if (!path) {
      return null;
    }
    try {
      return this.crypto.decryptBuffer(await readFile(path));
    } catch {
      return null;
    }
  }

  /** Apaga a foto e a miniatura; arquivo que já não existe não é erro. */
  async remove(id: string): Promise<void> {
    for (const variant of ["full", "thumb"] as const) {
      const path = this.pathOf(id, variant);
      if (path) {
        await rm(path, { force: true });
      }
    }
  }

  private pathOf(id: string, variant: ImageVariant): string | null {
    if (!UUID.test(id)) {
      return null;
    }
    const name = variant === "thumb" ? `${id}-thumb.bin` : `${id}.bin`;
    return join(uploadsRoot(), FOLDER, name);
  }
}
