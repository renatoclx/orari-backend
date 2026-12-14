import { describe, expect, it, vi } from "vitest";
import type { LocalFileStorage } from "../storage/local-file-storage.service";
import { companyLogoDataUrl } from "./company-logo";

// Cabeçalho mínimo de PNG: basta para o detector de tipo pelo conteúdo.
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

const storageWith = (content: Buffer | null) => {
  const read = vi.fn().mockResolvedValue(content);
  return { storage: { read } as unknown as LocalFileStorage, read };
};

describe("companyLogoDataUrl", () => {
  it("logo válida da pasta de empresas vira data URL image/png", async () => {
    const { storage, read } = storageWith(PNG);

    const result = await companyLogoDataUrl(
      "/uploads/companies/logo.png",
      storage,
    );

    expect(read).toHaveBeenCalledWith("/uploads/companies/logo.png");
    expect(result).toBe(`data:image/png;base64,${PNG.toString("base64")}`);
  });

  it("caminho que escapa para outra pasta devolve null sem ler arquivo", async () => {
    const { storage, read } = storageWith(PNG);

    const result = await companyLogoDataUrl(
      "/uploads/companies/../people/x.png",
      storage,
    );

    expect(result).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("URL externa devolve null sem ler arquivo", async () => {
    const { storage, read } = storageWith(PNG);

    expect(
      await companyLogoDataUrl("https://exemplo.com/logo.png", storage),
    ).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("sem logo devolve null", async () => {
    const { storage } = storageWith(PNG);
    expect(await companyLogoDataUrl(null, storage)).toBeNull();
  });

  it("arquivo ausente devolve null", async () => {
    const { storage } = storageWith(null);
    expect(
      await companyLogoDataUrl("/uploads/companies/sumiu.png", storage),
    ).toBeNull();
  });

  it("arquivo que não é PNG nem JPEG devolve null", async () => {
    const { storage } = storageWith(Buffer.from("<svg></svg>"));
    expect(
      await companyLogoDataUrl("/uploads/companies/logo.png", storage),
    ).toBeNull();
  });
});
