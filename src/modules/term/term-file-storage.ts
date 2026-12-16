import { Injectable } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { uploadsRoot } from "../../common/storage/local-file-storage.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";

// Pasta dentro de UPLOADS_DIR: entra no backup, mas o /uploads público não a
// entrega (ver uploadsGate).
const FOLDER = "terms";
// Temporário: <uuid>.<hex>.tmp, na mesma pasta (o rename fica no mesmo disco).
const TEMP = /^[0-9a-f-]{36}\.[0-9a-f]{8,}\.tmp$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * PDF dos termos assinados em disco, cifrado (documento com dado de saúde). O
 * nome é o id do termo e o caminho só é montado com um UUID válido, para que
 * nenhum id chegue a outra pasta.
 */
@Injectable()
export class TermFileStorage {
  constructor(private readonly crypto: AnamnesisCryptoService) {}

  /**
   * Grava o PDF cifrado num arquivo temporário único e devolve o nome dele.
   * Duas gerações simultâneas não escrevem no mesmo arquivo; só a que ganhar o
   * registro no banco chama `commit`.
   */
  async saveTemp(id: string, pdf: Buffer): Promise<string> {
    if (!UUID.test(id)) throw new Error("Id de termo inválido");
    const name = `${id}.${randomBytes(8).toString("hex")}.tmp`;
    await mkdir(join(uploadsRoot(), FOLDER), { recursive: true });
    await writeFile(
      join(uploadsRoot(), FOLDER, name),
      this.crypto.encryptBuffer(pdf),
    );
    return name;
  }

  /** Torna o temporário o arquivo definitivo do termo (rename é atômico). */
  async commit(id: string, tempName: string): Promise<void> {
    const path = this.pathOf(id);
    if (!path) throw new Error("Id de termo inválido");
    await rename(this.tempPath(tempName), path);
  }

  /** Apaga o temporário; se já não existe, tudo bem. */
  async discard(tempName: string): Promise<void> {
    await rm(this.tempPath(tempName), { force: true });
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

  private tempPath(name: string): string {
    if (!TEMP.test(name)) throw new Error("Nome de temporário inválido");
    return join(uploadsRoot(), FOLDER, name);
  }

  private pathOf(id: string): string | null {
    return UUID.test(id) ? join(uploadsRoot(), FOLDER, `${id}.pdf.bin`) : null;
  }
}
