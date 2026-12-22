import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import {
  formatDateTime,
  formatDocument,
} from "../anamnesis/anamnesis-pdf-format";

export interface TermRevocationPdfInput {
  company: {
    name: string;
    /** Logo como data URL; sem ela o cabeçalho é só o nome. */
    logo: string | null;
    address: string | null;
    phone: string | null;
  };
  title: string;
  client: { name: string; document: string };
  professional: { name: string; registration: string | null };
  /** Data da última assinatura do termo. */
  signedAt: Date;
  revokedAt: Date;
  /** `client`: o próprio cliente, pelo app; senão, o usuário da plataforma. */
  revokedBy: { client: boolean; userName: string | null };
  reason: string | null;
  /** SHA-256 do PDF assinado, que identifica o arquivo original. */
  pdfSha256: string;
  timeZone: string;
  generatedAt: Date;
}

/**
 * Comprovante de revogação: uma página, com os dados fixos da revogação. O PDF
 * assinado não muda (o hash dele está guardado); este documento só o complementa.
 * Cabeçalho e rodapé repetem o visual do PDF assinado.
 */
export function buildTermRevocationPdf(
  input: TermRevocationPdfInput,
): TDocumentDefinitions {
  const { company, timeZone } = input;
  const footerText = [company.address, company.phone]
    .filter(Boolean)
    .join(" · ");
  const row = (label: string, value: string): Content => ({
    text: [{ text: `${label}: `, bold: true }, value],
    margin: [0, 0, 0, 4],
  });

  const revokedBy = input.revokedBy.client
    ? "O cliente, pelo app"
    : `${input.revokedBy.userName ?? "Um usuário"}, na plataforma, a pedido do cliente`;

  return {
    pageSize: "A4",
    pageMargins: [40, 70, 40, 56],
    defaultStyle: { font: "Roboto", fontSize: 10 },
    info: { title: "Comprovante de revogação" },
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
    footer: () => ({
      columns: [
        { text: footerText },
        {
          // Data de geração: o comprovante é feito na hora de baixar.
          text: `Gerado em ${formatDateTime(input.generatedAt, timeZone)}`,
          alignment: "right",
          width: 140,
        },
      ],
      fontSize: 8,
      margin: [40, 0, 40, 0],
    }),
    content: [
      {
        text: "Comprovante de revogação",
        font: "Jakarta",
        bold: true,
        fontSize: 16,
        alignment: "center",
        margin: [0, 0, 0, 16],
      },
      row("Estabelecimento", company.name),
      row("Documento", input.title),
      row(
        "Cliente",
        `${input.client.name} (CPF ${formatDocument(input.client.document)})`,
      ),
      row(
        "Profissional",
        [input.professional.name, input.professional.registration]
          .filter(Boolean)
          .join(" · "),
      ),
      row("Assinado em", formatDateTime(input.signedAt, timeZone)),
      row("Revogado em", formatDateTime(input.revokedAt, timeZone)),
      row("Revogado por", revokedBy),
      ...(input.reason ? [row("Motivo", input.reason)] : []),
      {
        text: [
          { text: "Código do documento assinado: ", bold: true },
          "identifica o arquivo original do documento assinado; qualquer alteração nele mudaria este código.",
        ],
        margin: [0, 10, 0, 2],
      },
      { text: input.pdfSha256, fontSize: 8, margin: [0, 0, 0, 14] },
      {
        text: "A partir da data da revogação, o documento acima deixa de valer. O arquivo assinado continua guardado, sem alteração, como registro do que foi assinado.",
        margin: [0, 4, 0, 0],
      },
    ],
  };
}
