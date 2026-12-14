import { Injectable } from "@nestjs/common";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { uploadsRoot } from "../../common/storage/local-file-storage.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";

// Pasta dentro de UPLOADS_DIR: entra no backup, mas o /uploads público não a
// entrega (ver uploadsGate).
const FOLDER = "terms";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * PDF dos termos assinados em disco, cifrado (documento com dado de saúde). O
 * nome é o id do termo e o caminho só é montado com um UUID válido, para que
 * nenhum id chegue a outra pasta.
 */
@Injectable()
export class TermFileStorage {
  constructor(private readonly crypto: AnamnesisCryptoService) {}

  async save(id: string, pdf: Buffer): Promise<void> {
    const path = this.pathOf(id);
    if (!path) throw new Error("Id de termo inválido");
    await mkdir(join(uploadsRoot(), FOLDER), { recursive: true });
    await writeFile(path, this.crypto.encryptBuffer(pdf));
  }

  /** PDF original, ou null se o id é inválido, o arquivo não existe ou não decifra. */
  async read(id: string): Promise<Buffer | null> {
    const path = this.pathOf(id);
    if (!path) return null;
    try {
      return this.crypto.decryptBuffer(await readFile(path));
    } catch {
      return null;
    }
  }

  private pathOf(id: string): string | null {
    return UUID.test(id) ? join(uploadsRoot(), FOLDER, `${id}.pdf.bin`) : null;
  }
}
