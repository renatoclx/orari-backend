import { beforeAll, describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/no-require-imports
import pdfmake = require("pdfmake");
import { configurePdfFonts } from "../../common/pdf/pdf-fonts";
import type { TermDoc } from "./term-content-rules";
import {
  buildTermPdf,
  termDocToPdf,
  type TermPdfInput,
} from "./term-pdf-document";

// PNG de 1x1 pixel (válido).
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const DOCUMENT_ID = "6f1c2b0e-8a41-4d55-9c1a-0a5b2f3d4e5f";

const body: TermDoc = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "Título" }],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Eu, " },
        { type: "text", text: "Maria", marks: [{ type: "bold" }] },
      ],
    },
  ],
};

const input = (over: Partial<TermPdfInput> = {}): TermPdfInput => ({
  company: {
    name: "Studio Aurora",
    logo: null,
    address: "Rua A, 10 - Centro - Natal/RN - CEP 59000-000",
    phone: "(84) 99999-0000",
    city: "Natal",
  },
  title: "Termo de consentimento",
  subtitle: "Toxina botulínica",
  body,
  checkItems: [
    { label: "Autorizo o uso das imagens", checked: true },
    { label: "Recebi as orientações", checked: false },
  ],
  client: { name: "Maria Souza", document: "12345678901" },
  professional: { name: "Dra. Ana", registration: "Coren 1" },
  signatures: [
    {
      role: "PROFESSIONAL",
      image: PNG,
      signedAt: new Date("2026-12-10T13:05:00Z"),
      method: "PANEL",
      style: "TYPED",
      ip: "10.0.0.1",
      userAgent: "Chrome",
      panelUserName: "Ana Paula",
    },
    {
      role: "CLIENT",
      image: PNG,
      signedAt: new Date("2026-12-11T09:00:00Z"),
      method: "IN_PERSON",
      style: "DRAWN",
      ip: "10.0.0.2",
      userAgent: "Safari",
      panelUserName: "Júlia Recepção",
    },
  ],
  documentId: DOCUMENT_ID,
  templateName: "Consentimento",
  templateVersion: 3,
  sentAt: new Date("2026-12-10T12:00:00Z"),
  timeZone: "America/Fortaleza",
  ...over,
});

describe("termDocToPdf", () => {
  it("lista ordenada com start e texto em itálico", () => {
    const content = termDocToPdf({
      type: "doc",
      content: [
        {
          type: "orderedList",
          attrs: { start: 3, type: "a" },
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "Item", marks: [{ type: "italic" }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });

    const list = content[0] as { ol: unknown[]; start: number; type: string };
    expect(list.start).toBe(3);
    expect(list.type).toBe("lower-alpha");
    expect(JSON.stringify(list.ol)).toContain('"italics":true');
  });

  it("nó desconhecido é ignorado, sem virar undefined no conteúdo", () => {
    const content = termDocToPdf({
      type: "doc",
      content: [
        { type: "table" },
        {
          type: "bulletList",
          content: [{ type: "image" }, { type: "listItem", content: [] }],
        },
        { type: "paragraph", content: [{ type: "text", text: "ok" }] },
      ],
    } as unknown as TermDoc) as { ul?: unknown[] }[];

    expect(content).toHaveLength(2);
    expect(content.every((item) => item !== undefined)).toBe(true);
    expect(content[0].ul).toHaveLength(1);
  });

  it("textos vizinhos ficam no mesmo parágrafo e hardBreak vira quebra de linha", () => {
    const [paragraph] = termDocToPdf({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Eu, " },
            { type: "text", text: "Maria" },
            { type: "hardBreak" },
            { type: "text", text: "fim" },
          ],
        },
      ],
    }) as { text: { text: string }[] }[];

    expect(paragraph.text.map((part) => part.text).join("")).toBe(
      "Eu, Maria\nfim",
    );
  });

  it("título nível 2 e 3 viram textos em negrito de tamanhos diferentes", () => {
    const [h2, h3] = termDocToPdf({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "A" }],
        },
        {
          type: "heading",
          attrs: { level: 3 },
          content: [{ type: "text", text: "B" }],
        },
      ],
    }) as { fontSize: number; bold: boolean }[];

    expect(h2.bold && h3.bold).toBe(true);
    expect(h2.fontSize).toBeGreaterThan(h3.fontSize);
  });
});

describe("buildTermPdf", () => {
  beforeAll(() => configurePdfFonts());

  const pagesOf = async (definition: ReturnType<typeof buildTermPdf>) => {
    const buffer = await pdfmake.createPdf(definition).getBuffer();
    return buffer.toString("latin1").match(/\/Type \/Page\b/g)?.length ?? 0;
  };

  it("gera duas páginas (termo e comprovante)", async () => {
    expect(await pagesOf(buildTermPdf(input()))).toBe(2);
  });

  it("assinatura pelo app mostra 'Pelo app'", () => {
    const base = input();
    const signatures = base.signatures.map((signature) => ({
      ...signature,
      method: "APP" as const,
    }));
    const text = JSON.stringify(buildTermPdf({ ...base, signatures }).content);
    expect(text).toContain("Pelo app");
  });

  it("o comprovante traz o número do documento, os textos fixos e o fuso da empresa", () => {
    const text = JSON.stringify(buildTermPdf(input()).content);

    expect(text).toContain("Comprovante de assinatura eletrônica");
    expect(text).toContain(DOCUMENT_ID);
    expect(text).toContain("Consentimento");
    expect(text).toContain("Na plataforma");
    expect(text).toContain("Assinatura");
    expect(text).toContain("Desenhada");
    expect(text).toContain("Digitada");
    expect(text).toContain("Presencialmente, neste aparelho");
    expect(text).toContain("10.0.0.2");
    expect(text).toContain("Júlia Recepção");
    // 13:05 UTC em Fortaleza (UTC-3).
    expect(text).toContain("10/12/2026 10:05");
    expect(text).toContain(
      "Identidade do cliente conferida por CPF e data de nascimento",
    );
    expect(text).toContain(
      "O código deste arquivo está registrado. Qualquer alteração no arquivo mudará seu código.",
    );
  });

  it("página do termo: itens marcados, cidade e data da última assinatura, CPF e registro", () => {
    const text = JSON.stringify(buildTermPdf(input()).content);

    // Caixa desenhada (a fonte não tem ☑/☐): marcada tem caixa + 2 traços do "v".
    type Item = { columns?: { width?: unknown; canvas?: unknown[] }[] };
    const items = buildTermPdf(input()).content as unknown as Item[];
    const boxes = items.filter((item) => item.columns?.[0]?.width === 14);
    expect(text).toContain("Autorizo o uso das imagens");
    expect(text).toContain("Recebi as orientações");
    expect(boxes.map((box) => box.columns?.[0].canvas?.length)).toEqual([3, 1]);
    expect(text).toContain("Natal, 11 de dezembro de 2026");
    expect(text).toContain("123.456.789-01");
    expect(text).toContain("Coren 1");
  });

  it("sem logo, sem subtítulo e sem dados opcionais o PDF ainda é gerado", async () => {
    const definition = buildTermPdf(
      input({
        subtitle: null,
        company: {
          name: "X",
          logo: null,
          address: null,
          phone: null,
          city: null,
        },
        professional: { name: "Dra. Ana", registration: null },
        signatures: input().signatures.map((s) => ({
          ...s,
          ip: null,
          userAgent: null,
          panelUserName: null,
        })),
      }),
    );

    expect(await pagesOf(definition)).toBe(2);
  });
});
