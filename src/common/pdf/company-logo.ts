import { posix } from "node:path";
import { detectImageExtension } from "../storage/image-type";
import type { LocalFileStorage } from "../storage/local-file-storage.service";

// Só as logos gravadas pelo upload (pasta companies) são lidas para o PDF.
const LOGO_PUBLIC_PREFIX = "/uploads/companies/";
const IMAGE_MIME = { jpg: "image/jpeg", png: "image/png" } as const;

/**
 * Logo da clínica como data URL (PNG ou JPEG, conferidos pelo conteúdo do
 * arquivo). A logo é enfeite: qualquer problema (sem logo, URL externa, arquivo
 * ausente ou de outro formato) resulta em PDF sem ela, nunca em erro.
 */
export async function companyLogoDataUrl(
  logoUrl: string | null,
  storage: LocalFileStorage,
): Promise<string | null> {
  // Normaliza antes de conferir a pasta: "/uploads/companies/../people/x.png"
  // começa com o prefixo, mas aponta para a pasta das fotos de pessoas.
  const path = logoUrl && posix.normalize(logoUrl);
  if (!path?.startsWith(LOGO_PUBLIC_PREFIX)) {
    return null;
  }

  const content = await storage.read(path);
  const extension = content && detectImageExtension(content);
  if (!content || !extension) {
    return null;
  }

  return `data:${IMAGE_MIME[extension]};base64,${content.toString("base64")}`;
}
