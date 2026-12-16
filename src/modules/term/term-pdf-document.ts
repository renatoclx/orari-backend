import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import {
  formatDateTime,
  formatDocument,
} from "../anamnesis/anamnesis-pdf-format";
import { toZonedParts } from "../../common/time/time-zone";
import type { TermBlock, TermDoc, TermInline } from "./term-content-rules";
import { MONTHS } from "./term-fill";

export interface TermPdfInput {
  company: {
    name: string;
    /** Logo como data URL; sem ela o cabeçalho é só o nome. */
    logo: string | null;
    address: string | null;
    phone: string | null;
    city: string | null;
  };
  title: string;
  subtitle: string | null;
  body: TermDoc;
  checkItems: { label: string; checked: boolean }[];
  client: { name: string; document: string };
  professional: { name: string; registration: string | null };
  signatures: {
    role: "PROFESSIONAL" | "CLIENT";
    /** PNG em data URL (já decifrado). */
    image: string;
    signedAt: Date;
    method: "PANEL" | "IN_PERSON" | "APP";
    style: "DRAWN" | "TYPED";
    ip: string | null;
    userAgent: string | null;
    panelUserName: string | null;
  }[];
  documentId: string;
  templateName: string;
  templateVersion: number;
  sentAt: Date;
  timeZone: string;
}

// Tipo da lista numerada do editor → estilo de numeração do pdfmake.
const ORDERED_TYPES: Record<string, string> = {
  a: "lower-alpha",
  A: "upper-alpha",
  i: "lower-roman",
  I: "upper-roman",
};

const METHOD_LABELS = {
  PANEL: "Na plataforma",
  IN_PERSON: "Presencialmente, neste aparelho",
  APP: "Pelo app",
} as const;

const STYLE_LABELS = {
  DRAWN: "Desenhada",
  TYPED: "Digitada",
} as const;

// Texto do parágrafo: nós vizinhos (ex.: "Eu, " + "Maria") viram trechos do
// mesmo parágrafo, cada um com o próprio negrito/itálico.
function inlineRuns(nodes: TermInline[] = []): Content[] {
  return nodes.map((node) => {
    if (node.type === "hardBreak") return { text: "\n" };
    // Campo sem valor não deveria chegar aqui (o envio preenche tudo).
    if (node.type === "placeholder") return { text: "" };
    const marks = node.marks?.map((mark) => mark.type) ?? [];
    return {
      text: node.text,
      ...(marks.includes("bold") && { bold: true }),
      ...(marks.includes("italic") && { italics: true }),
    };
  });
}

// Bloco que o PDF não conhece (conteúdo de versão futura do editor) é ignorado.
function blocksToPdf(blocks: TermBlock[]): Content[] {
  return blocks.flatMap((block) => {
    const content = blockToPdf(block);
    return content ? [content] : [];
  });
}

function blockToPdf(block: TermBlock): Content | null {
  switch (block.type) {
    case "heading":
      return {
        text: inlineRuns(block.content),
        font: "Jakarta",
        bold: true,
        fontSize: block.attrs.level === 2 ? 13 : 11,
        margin: [0, 8, 0, 4],
      };
    case "bulletList":
      return { ul: blocksToPdf(block.content), margin: [0, 0, 0, 6] };
    case "orderedList": {
      const type = block.attrs?.type ? ORDERED_TYPES[block.attrs.type] : null;
      return {
        ol: blocksToPdf(block.content),
        start: block.attrs?.start ?? 1,
        ...(type && { type }),
        margin: [0, 0, 0, 6],
      } as Content;
    }
    case "listItem":
      return { stack: blocksToPdf(block.content) };
    case "paragraph":
      return {
        // Parágrafo vazio ainda ocupa uma linha, como no editor.
        text: block.content?.length ? inlineRuns(block.content) : " ",
        margin: [0, 0, 0, 6],
        alignment: "justify",
      };
    default:
      return null;
  }
}

/** Texto do termo (JSON do editor) como conteúdo do pdfmake. */
export function termDocToPdf(doc: TermDoc): Content[] {
  return blocksToPdf(doc.content);
}

// Caixa de marcar desenhada (Roboto não tem ☑/☐ e a caixa sairia em branco).
function checkItem(item: { label: string; checked: boolean }): Content {
  return {
    columns: [
      {
        width: 14,
        canvas: [
          { type: "rect", x: 0, y: 2, w: 9, h: 9, lineWidth: 1 },
          ...(item.checked
            ? [
                {
                  type: "line",
                  x1: 1.8,
                  y1: 6.5,
                  x2: 4,
                  y2: 9,
                  lineWidth: 1.4,
                },
                { type: "line", x1: 4, y1: 9, x2: 8, y2: 3.5, lineWidth: 1.4 },
              ]
            : []),
        ],
      },
      { width: "*", text: item.label },
    ],
    columnGap: 4,
    margin: [0, 0, 0, 3],
  } as Content;
}

function signatureColumn(
  signature: TermPdfInput["signatures"][number] | undefined,
  name: string,
  detail: string | null,
): Content {
  return {
    width: "*",
    stack: [
      signature
        ? { image: signature.image, fit: [160, 60], margin: [0, 0, 0, 2] }
        : { text: " ", margin: [0, 0, 0, 50] },
      {
        canvas: [
          { type: "line", x1: 0, y1: 0, x2: 200, y2: 0, lineWidth: 0.7 },
        ],
      },
      { text: name, bold: true, margin: [0, 3, 0, 0] },
      ...(detail ? [{ text: detail, fontSize: 9 }] : []),
    ],
  } as Content;
}

const longDate = (date: Date, timeZone: string) => {
  const { day, month, year } = toZonedParts(date, timeZone);
  return `${day} de ${MONTHS[month - 1]} de ${year}`;
};

function receipt(input: TermPdfInput): Content[] {
  const { timeZone } = input;
  const row = (label: string, value: string): Content => ({
    text: [{ text: `${label}: `, bold: true }, value],
    margin: [0, 0, 0, 3] as [number, number, number, number],
  });
  const partyOf = (role: "PROFESSIONAL" | "CLIENT") =>
    role === "CLIENT" ? input.client.name : input.professional.name;

  return [
    {
      text: "Comprovante de assinatura eletrônica",
      font: "Jakarta",
      bold: true,
      fontSize: 16,
      alignment: "center",
      pageBreak: "before",
      margin: [0, 0, 0, 14],
    },
    row("Número do documento", input.documentId),
    row("Modelo", `${input.templateName} (versão ${input.templateVersion})`),
    row("Enviado em", formatDateTime(input.sentAt, timeZone)),
    ...input.signatures.flatMap((signature): Content[] => [
      {
        text:
          signature.role === "CLIENT"
            ? "Assinatura do cliente"
            : "Assinatura do profissional",
        font: "Jakarta",
        bold: true,
        fontSize: 12,
        margin: [0, 12, 0, 4],
      },
      row("Quem", partyOf(signature.role)),
      row("Quando", formatDateTime(signature.signedAt, timeZone)),
      row("Forma de assinatura", METHOD_LABELS[signature.method]),
      row("Assinatura", STYLE_LABELS[signature.style]),
      ...(signature.ip ? [row("IP", signature.ip)] : []),
      ...(signature.userAgent ? [row("Aparelho", signature.userAgent)] : []),
      ...(signature.panelUserName
        ? [row("Usuário(a) da plataforma", signature.panelUserName)]
        : []),
    ]),
    {
      text: "Identidade do cliente conferida por CPF e data de nascimento",
      margin: [0, 14, 0, 6],
    },
    {
      text: "O código deste arquivo está registrado. Qualquer alteração no arquivo mudará seu código.",
      italics: true,
      fontSize: 9,
    },
  ];
}

/** PDF do termo assinado: página do termo e página do comprovante. */
export function buildTermPdf(input: TermPdfInput): TDocumentDefinitions {
  const { company, timeZone } = input;
  const professional = input.signatures.find((s) => s.role === "PROFESSIONAL");
  const client = input.signatures.find((s) => s.role === "CLIENT");
  const lastSigned = input.signatures.reduce<Date | null>(
    (last, s) => (!last || s.signedAt > last ? s.signedAt : last),
    null,
  );
  const placeAndDate = lastSigned
    ? [company.city, longDate(lastSigned, timeZone)].filter(Boolean).join(", ")
    : null;
  const footerText = [company.address, company.phone]
    .filter(Boolean)
    .join(" · ");

  return {
    pageSize: "A4",
    pageMargins: [40, 70, 40, 56],
    defaultStyle: { font: "Roboto", fontSize: 10 },
    info: { title: input.title },
    header: {
      stack: [
        ...(company.logo
          ? [{ image: company.logo, fit: [120, 30], alignment: "center" }]
          : []),
        {
          text: company.name,
          alignment: "center",
          fontSize: 9,
          margin: [0, 2, 0, 0],
        },
      ],
      margin: [40, 16, 40, 0],
    } as Content,
    footer: (currentPage, pageCount) => ({
      columns: [
        { text: footerText },
        {
          text: `Página ${currentPage} de ${pageCount}`,
          alignment: "right",
          width: 90,
        },
      ],
      fontSize: 8,
      margin: [40, 0, 40, 0],
    }),
    content: [
      {
        text: input.title,
        font: "Jakarta",
        bold: true,
        fontSize: 16,
        alignment: "center",
        margin: [0, 0, 0, input.subtitle ? 2 : 10],
      },
      ...(input.subtitle
        ? [
            {
              text: input.subtitle,
              alignment: "center",
              color: "#555555",
              margin: [0, 0, 0, 10],
            } as Content,
          ]
        : []),
      ...termDocToPdf(input.body),
      ...(input.checkItems.length
        ? [
            { text: "", margin: [0, 4, 0, 0] } as Content,
            ...input.checkItems.map(checkItem),
          ]
        : []),
      ...(placeAndDate
        ? [{ text: placeAndDate, margin: [0, 16, 0, 20] } as Content]
        : []),
      {
        columns: [
          signatureColumn(
            professional,
            input.professional.name,
            input.professional.registration,
          ),
          signatureColumn(
            client,
            input.client.name,
            `CPF ${formatDocument(input.client.document)}`,
          ),
        ],
        columnGap: 30,
        unbreakable: true,
      },
      ...receipt(input),
    ],
  };
}
