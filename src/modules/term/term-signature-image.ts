import { BadRequestException } from "@nestjs/common";

const PREFIX = "data:image/png;base64,";
export const SIGNATURE_MAX_BYTES = 200 * 1024;
// Os 8 primeiros bytes de todo arquivo PNG.
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Assinatura desenhada: PNG em data URL, até 200 KB. Confere o conteúdo (não só
 * o prefixo) para não gravar, cifrado, um arquivo qualquer.
 */
export function validateSignatureImage(dataUrl: string): void {
  const invalid = () => new BadRequestException("Assinatura inválida");
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(PREFIX)) {
    throw invalid();
  }
  const base64 = dataUrl.slice(PREFIX.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw invalid();
  const bytes = Buffer.from(base64, "base64");
  if (
    bytes.length > SIGNATURE_MAX_BYTES ||
    bytes.length <= PNG_MAGIC.length ||
    !bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)
  ) {
    throw invalid();
  }
}
