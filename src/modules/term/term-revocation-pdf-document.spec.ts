import { beforeAll, describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-require-imports
import pdfmake = require("pdfmake");
import { configurePdfFonts } from "../../common/pdf/pdf-fonts";
import {
  buildTermRevocationPdf,
  type TermRevocationPdfInput,
} from "./term-revocation-pdf-document";

const SHA = "a".repeat(64);

const input = (
  over: Partial<TermRevocationPdfInput> = {},
): TermRevocationPdfInput => ({
  company: {
    name: "Studio Aurora",
    logo: null,
    address: "Rua A, 10 - Centro - Natal/RN - CEP 59000-000",
    phone: "(84) 99999-0000",
  },
  title: "Termo de consentimento",
  client: { name: "Maria Souza", document: "12345678901" },
  professional: { name: "Dra. Ana", registration: "Coren 1" },
  signedAt: new Date("2026-12-11T09:00:00Z"),
  revokedAt: new Date("2026-12-14T15:30:00Z"),
  revokedBy: { client: true, userName: null },
  reason: null,
  pdfSha256: SHA,
  timeZone: "America/Fortaleza",
  generatedAt: new Date("2026-12-15T12:00:00Z"),
  ...over,
});

// Todo texto do documento (conteúdo e rodapé) numa string só.
const textOf = (over: Partial<TermRevocationPdfInput> = {}) => {
  const definition = buildTermRevocationPdf(input(over));
  const footer =
    typeof definition.footer === "function"
      ? definition.footer(1, 1, {
          width: 595,
          height: 842,
          orientation: "portrait",
        })
      : "";
  return JSON.stringify([definition.content, footer]);
};

describe("buildTermRevocationPdf", () => {
  beforeAll(() => configurePdfFonts());

  it("traz título, termo, cliente com CPF formatado e profissional", () => {
    const text = textOf();
    expect(text).toContain("Comprovante de revogação");
    expect(text).toContain("Studio Aurora");
    expect(text).toContain("Termo de consentimento");
    expect(text).toContain("Maria Souza");
    expect(text).toContain("CPF 123.456.789-01");
    expect(text).toContain("Dra. Ana");
    expect(text).toContain("Coren 1");
  });

  it("datas no relógio da empresa", () => {
    const text = textOf();
    expect(text).toContain("11/12/2026 06:00");
    expect(text).toContain("14/12/2026 12:30");
  });

  it("revogado pelo cliente no app", () => {
    expect(textOf()).toContain("O cliente, pelo app");
  });

  it("revogado na plataforma: nome do usuário e 'a pedido do cliente'", () => {
    const text = textOf({
      revokedBy: { client: false, userName: "Ana Paula" },
    });
    expect(text).toContain("Ana Paula, na plataforma, a pedido do cliente");
    expect(text).not.toContain("O cliente, pelo app");
  });

  it("motivo só aparece quando existe", () => {
    expect(textOf()).not.toContain("Motivo");
    expect(textOf({ reason: "Mudei de ideia" })).toContain("Mudei de ideia");
  });

  it("código do documento assinado e frase de encerramento", () => {
    const text = textOf();
    expect(text).toContain("Código do documento assinado");
    expect(text).toContain(SHA);
    expect(text).toContain(
      "A partir da data da revogação, o documento acima deixa de valer.",
    );
    expect(text).toContain("continua guardado, sem alteração");
  });

  it("rodapé com endereço, telefone e data de geração", () => {
    const text = textOf();
    expect(text).toContain("Rua A, 10");
    expect(text).toContain("(84) 99999-0000");
    expect(text).toContain("Gerado em 15/12/2026 09:00");
  });

  it("gera um PDF de uma página", async () => {
    const buffer = await pdfmake
      .createPdf(buildTermRevocationPdf(input({ reason: "x" })))
      .getBuffer();
    expect(buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect(buffer.toString("latin1").match(/\/Type \/Page\b/g)).toHaveLength(1);
  });
});
