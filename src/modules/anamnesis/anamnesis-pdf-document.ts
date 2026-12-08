import type { Column, Content, TDocumentDefinitions } from "pdfmake/interfaces";
import type { AnswerValue } from "./anamnesis-answer-rules";
import type {
  ApplicationMapAnswer,
  ApplicationPoint,
} from "./application-map-rules";
import {
  applicationMapTotal,
  formatAnswer,
  formatDate,
  formatDateTime,
  formatDose,
  yesNoDetail,
} from "./anamnesis-pdf-format";
import type { AnamnesisEntryView, AnamnesisView } from "./anamnesis.service";
import type { AnamnesisImageRef, ImageAnswer } from "./image-answer-rules";

type Question = AnamnesisView["version"]["questions"][number];

// Dados de quem emite e de quem é atendido, já formatados para o papel.
export interface PdfParty {
  name: string;
  /** Pares rótulo/valor exibidos no bloco; os vazios são omitidos. */
  details: [label: string, value: string | null | undefined][];
}

export interface AnamnesisPdfInput {
  view: AnamnesisView;
  clinic: PdfParty;
  /** Logo da clínica como data URL (PNG ou JPEG); sem ela, o cabeçalho é só texto. */
  clinicLogo?: string | null;
  client: PdfParty;
  issuedAt: Date;
  timeZone: string;
  /** O histórico é controle do profissional: a ficha pode ser impressa sem ele. */
  includeHistory: boolean;
  /**
   * Imagem do rosto do mapa de aplicação (data URL JPEG). Só é lida quando a
   * ficha tem esse tipo de pergunta; sem ela, o mapa sai como resumo em texto.
   */
  applicationMapImage: string | null;
  /**
   * Miniaturas das fotos das perguntas do tipo Imagem (id → data URL). Foto
   * sem miniatura (arquivo ausente) fica de fora do PDF.
   */
  answerImages?: Map<string, string>;
}

// Perguntas que acumulam a cada registro: a ficha mostra o último valor, e o
// histórico não as repete (cada item já traz a própria data).
const ACCUMULATING_TYPES = new Set(["APPLICATION_MAP", "IMAGE"]);

// Tamanho do arquivo assets/anamnesis/mapa-rosto.jpg: a altura na página sai
// da proporção, e os pontos (em % da imagem) caem no mesmo lugar da tela.
export const APPLICATION_MAP_IMAGE_SIZE = { width: 428, height: 553 };
const MAP_WIDTH = 200;
const MAP_HEIGHT =
  Math.round(
    ((MAP_WIDTH * APPLICATION_MAP_IMAGE_SIZE.height) /
      APPLICATION_MAP_IMAGE_SIZE.width) *
      100,
  ) / 100;
const round2 = (value: number) => Math.round(value * 100) / 100;

// "2026-10-20" → "20/10/2026" (a data do ponto é só o dia, sem fuso).
const formatPointDate = (date: string) => date.split("-").reverse().join("/");

/**
 * Aplicações anteriores de um ponto, da mais recente para a mais antiga:
 * "Antes: 10/09/2026 · 1,5 ml · SC; 01/08/2026 · 4 U · ID". Vazio sem histórico.
 */
const pointHistoryLine = (point: ApplicationPoint) =>
  point.history?.length
    ? `Antes: ${[...point.history]
        .reverse()
        .map(
          (item) =>
            `${formatPointDate(item.date)} · ${formatDose(item)} · ${item.via}`,
        )
        .join("; ")}`
    : "";

/**
 * Tabela dos pontos, agrupada pela data da aplicação (uma linha com a data,
 * depois os pontos), com a Dose total no fim, da data mais antiga para a
 * mais recente.
 */
const applicationMapTable = (points: ApplicationPoint[]) => {
  // Em ordem de data: a data é informada à mão e a nova aplicação num ponto
  // antigo muda a data dele, então a ordem dos pontos não é a cronológica.
  const dates = [...new Set(points.map((point) => point.date))].sort();
  return {
    table: {
      headerRows: 1,
      dontBreakRows: true,
      widths: ["*", 50, 28],
      body: [
        [
          { text: "Região", font: "Jakarta", fontSize: 9 },
          { text: "Dose", font: "Jakarta", fontSize: 9, alignment: "right" },
          { text: "Via", font: "Jakarta", fontSize: 9, alignment: "center" },
        ],
        ...dates.flatMap((date) => {
          const ofDate = points.filter((point) => point.date === date);
          return [
            [
              // Só a data: a soma das doses fica na Dose total.
              { text: formatPointDate(date), bold: true, colSpan: 3 },
              {},
              {},
            ],
            ...ofDate.map((point) => [
              {
                // A bolinha da cor liga a linha ao ponto no rosto (sem número).
                text: [
                  { text: "● ", color: point.color },
                  point.region,
                  // O que já foi feito no mesmo lugar, em letra menor e cinza.
                  ...(point.history?.length
                    ? [
                        {
                          text: `\n${pointHistoryLine(point)}`,
                          fontSize: 8,
                          color: "#71717A",
                        },
                      ]
                    : []),
                ],
                margin: [8, 0, 0, 0],
              },
              { text: formatDose(point), alignment: "right" as const },
              { text: point.via, alignment: "center" as const },
            ]),
          ];
        }),
        [
          { text: "Dose total", bold: true },
          {
            text: applicationMapTotal(points),
            bold: true,
            alignment: "right" as const,
            colSpan: 2,
          },
          {},
        ],
      ],
    },
    layout: "lightHorizontalLines",
  };
};

// Até quantos pontos o mapa cabe num bloco que não se divide entre páginas.
// Acima disso o pdfmake descartaria o bloco inteiro (bloco inquebrável maior
// que a página).
const MAP_SIDE_BY_SIDE_MAX = 25;

/**
 * Mapa de aplicação no papel: a imagem com os pontos desenhados por cima (o
 * canvas sobe a altura da imagem com relativePosition, sem ocupar espaço) e
 * a tabela região, dose e via, com o total por unidade.
 */
const applicationMapQuestion = (
  question: Question,
  { points }: ApplicationMapAnswer,
  image: string,
): Content => {
  const title: Content[] = [
    { text: question.label, font: "Jakarta" },
    ...(question.helpText
      ? [{ text: question.helpText, italics: true, fontSize: 8 }]
      : []),
  ];
  const face = {
    width: MAP_WIDTH,
    stack: [
      { image, width: MAP_WIDTH },
      {
        relativePosition: { x: 0, y: -MAP_HEIGHT },
        canvas: points.map((point) => ({
          type: "ellipse" as const,
          x: round2((MAP_WIDTH * point.x) / 100),
          y: round2((MAP_HEIGHT * point.y) / 100),
          r1: 5,
          r2: 5,
          color: point.color,
          lineColor: "#ffffff",
          lineWidth: 1.5,
        })),
      },
    ],
  };
  const table = applicationMapTable(points);
  const margin: [number, number, number, number] = [0, 0, 0, 16];

  // A lista fica sempre ao lado do rosto. Mapa pequeno não se divide entre
  // páginas; o grande não pode ser inquebrável (o pdfmake o descartaria),
  // então a lista continua na mesma coluna da página seguinte, com o
  // cabeçalho repetido.
  return {
    unbreakable: points.length <= MAP_SIDE_BY_SIDE_MAX,
    stack: [
      ...title,
      {
        columns: [face, { width: "*", ...table }],
        columnGap: 16,
        margin: [0, 4, 0, 0],
      },
    ],
    margin,
  } as Content;
};

// Fotos no papel: miniaturas quadradas (a de 480 px, o PDF fica leve), duas
// por linha, com os cantos arredondados como na tela.
const THUMB_SIZE = 248;
const THUMBS_PER_ROW = 2;
const THUMB_GAP = 16;
const THUMB_RADIUS = 6;

/**
 * O pdfmake não recorta imagem: os cantos arredondados são quatro "cantos"
 * brancos desenhados por cima (o quadrado do canto menos o quarto de círculo).
 */
const roundedCorners = (): Content => {
  const r = THUMB_RADIUS;
  const s = THUMB_SIZE;
  const steps = 6;
  // cx, cy: centro do arco; vx, vy: o vértice do quadrado (ponta do canto).
  const corner = (
    cx: number,
    cy: number,
    vx: number,
    vy: number,
    start: number,
  ) => {
    const arc = Array.from({ length: steps + 1 }, (_, index) => {
      const angle = ((start + (90 * index) / steps) * Math.PI) / 180;
      return {
        x: round2(cx + r * Math.cos(angle)),
        y: round2(cy + r * Math.sin(angle)),
      };
    });
    // A máscara passa meio ponto para fora da foto: sem isso, a borda da
    // imagem aparece como um fio claro na quina.
    const out = 0.5;
    const dx = vx === 0 ? -out : out;
    const dy = vy === 0 ? -out : out;
    const push = ({ x, y }: { x: number; y: number }) => ({
      x: x === vx ? x + dx : x,
      y: y === vy ? y + dy : y,
    });
    return {
      type: "polyline" as const,
      closePath: true,
      points: [
        { x: vx + dx, y: vy + dy },
        push(arc[0]),
        ...arc,
        push(arc[arc.length - 1]),
      ],
      // Só preenchimento: um contorno comeria a borda da foto perto do canto.
      color: "#ffffff",
    };
  };
  return {
    relativePosition: { x: 0, y: -THUMB_SIZE },
    canvas: [
      corner(r, r, 0, 0, 180),
      corner(s - r, r, s, 0, 270),
      corner(s - r, s - r, s, s, 0),
      corner(r, s - r, 0, s, 90),
    ],
  };
};

const thumbCell = (image: AnamnesisImageRef, dataUrl: string): Column => ({
  width: THUMB_SIZE,
  stack: [
    { image: dataUrl, width: THUMB_SIZE, height: THUMB_SIZE },
    roundedCorners(),
    // Legenda embaixo da foto; sem legenda, nenhum texto.
    ...(image.caption
      ? [
          {
            text: image.caption,
            fontSize: 8,
            margin: [0, 2, 0, 0] as [number, number, number, number],
          },
        ]
      : []),
  ],
});

/**
 * Pergunta do tipo Imagem: as fotos agrupadas pela data em que entraram (em
 * ordem cronológica), em linhas de quatro miniaturas com a legenda embaixo.
 */
const imageQuestion = (
  question: Question,
  { images }: ImageAnswer,
  thumbs: Map<string, string>,
): Content => {
  const byDate = new Map<string, Column[]>();
  for (const image of images) {
    const dataUrl = thumbs.get(image.id);
    if (!dataUrl) continue;
    const cells = byDate.get(image.date) ?? [];
    cells.push(thumbCell(image, dataUrl));
    byDate.set(image.date, cells);
  }

  const groups = [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([date, cells]) => {
      const rows: Content[] = [];
      for (let index = 0; index < cells.length; index += THUMBS_PER_ROW) {
        rows.push({
          columns: cells.slice(index, index + THUMBS_PER_ROW),
          columnGap: THUMB_GAP,
          margin: [0, 0, 0, 8],
        });
      }
      // A data não fica sozinha no fim da página: vai com a primeira linha.
      const [firstRow, ...rest] = rows;
      return [
        {
          unbreakable: true,
          stack: [
            { text: formatPointDate(date), bold: true, margin: [0, 4, 0, 4] },
            firstRow,
          ],
        },
        ...rest.map((row) => ({ unbreakable: true, stack: [row] })),
      ];
    });

  return {
    stack: [
      { text: question.label, font: "Jakarta" },
      ...(question.helpText
        ? [{ text: question.helpText, italics: true, fontSize: 8 }]
        : []),
      ...(groups.length > 0 ? groups : [{ text: "--", margin: [0, 2, 0, 0] }]),
    ],
    margin: [0, 0, 0, 16],
  } as Content;
};

const SIGNATURE_LINE_WIDTH = 260;
// Até este tamanho, a pergunta e a resposta não se separam entre páginas. Uma
// resposta maior (texto longo vai a 5.000 caracteres) pode passar de uma
// página, e um bloco indivisível assim seria cortado: ela quebra normalmente.
const KEEP_TOGETHER_MAX_CHARS = 1200;
// Largura útil da página A4 (595 pt) menos as margens laterais (40 + 40).
const CONTENT_WIDTH = 515;

// Quem registrou: o profissional vinculado ou, sem vínculo, o usuário.
const authorOf = (entry: AnamnesisEntryView) =>
  entry.authorProfessional?.name ?? entry.authorUser.name;

const detailsTable = (party: PdfParty): Content => ({
  table: {
    widths: [90, "*"],
    body: party.details
      .filter(([, value]) => Boolean(value))
      .map(([label, value]) => [
        { text: label, bold: true },
        { text: value as string },
      ]),
  },
  layout: "noBorders",
  margin: [0, 0, 0, 4],
});

const answersOf = (
  questions: Question[],
  entry: AnamnesisEntryView,
  {
    onlyAnswered,
    mapImage,
    latestMaps,
    images,
  }: {
    onlyAnswered: boolean;
    mapImage: string | null;
    /** Miniaturas das fotos (id → data URL). */
    images?: Map<string, string>;
    /**
     * Ficha: o mapa é um só e vai acumulando as aplicações, então ele sai como
     * está no último registro (com os pontos dos acompanhamentos), por pergunta.
     */
    latestMaps?: Map<string, AnswerValue>;
  },
): Content[] => {
  const byQuestion = new Map(
    entry.answers.map((answer) => [answer.questionId, answer.value]),
  );

  return questions
    .filter((question) => !onlyAnswered || byQuestion.has(question.id))
    .map((question) => {
      const value =
        ACCUMULATING_TYPES.has(question.type) && latestMaps?.has(question.id)
          ? latestMaps.get(question.id)
          : byQuestion.get(question.id);
      if (question.type === "IMAGE" && value) {
        return imageQuestion(
          question,
          value as ImageAnswer,
          images ?? new Map<string, string>(),
        );
      }
      // Mapa respondido (e com a imagem): a imagem com os pontos e a tabela,
      // sempre na mesma página que o título.
      if (question.type === "APPLICATION_MAP" && value && mapImage) {
        return applicationMapQuestion(
          question,
          value as ApplicationMapAnswer,
          mapImage,
        );
      }

      const detail = yesNoDetail(question, value);
      const answer = formatAnswer(question, value);
      return {
        // O título não fica sozinho no fim da página, longe da resposta.
        unbreakable:
          answer.length + (detail?.text.length ?? 0) <= KEEP_TOGETHER_MAX_CHARS,
        stack: [
          // Título da pergunta na fonte dos títulos (Jakarta, semi-negrito).
          { text: question.label, font: "Jakarta" },
          ...(question.helpText
            ? [{ text: question.helpText, italics: true, fontSize: 8 }]
            : []),
          // Folga entre a pergunta e a resposta, e entre uma pergunta e a outra,
          // para a leitura não embolar.
          {
            text: answer,
            margin: [0, 2, 0, 0] as [number, number, number, number],
          },
          // O "Qual?" do sim vem abaixo da resposta, como uma pergunta própria.
          ...(detail
            ? [
                {
                  text: detail.label,
                  bold: true,
                  margin: [0, 4, 0, 0] as [number, number, number, number],
                },
                {
                  text: detail.text,
                  margin: [0, 2, 0, 0] as [number, number, number, number],
                },
              ]
            : []),
        ],
        margin: [0, 0, 0, 16] as [number, number, number, number],
      };
    });
};

// Linha fina e cinza que separa os dados de quem emite e de quem é atendido
// das respostas, no lugar de um título. É uma função porque o pdfmake altera o
// nó ao desenhar: um objeto compartilhado quebraria o PDF seguinte.
const divider = (): Content => ({
  canvas: [
    {
      type: "line",
      x1: 0,
      y1: 0,
      x2: CONTENT_WIDTH,
      y2: 0,
      lineWidth: 0.5,
      lineColor: "#d4d4d8",
    },
  ],
  margin: [0, 8, 0, 12],
});

const signatureBlock = (
  clientName: string,
  responsibilityTerm: string | null,
): Content => ({
  // Mantém o termo, a linha e o nome juntos, na mesma página.
  unbreakable: true,
  stack: [
    // O termo vem logo acima da assinatura: é o que o cliente declara ao assinar.
    ...(responsibilityTerm
      ? [
          {
            text: responsibilityTerm,
            alignment: "justify" as const,
            fontSize: 9,
            margin: [0, 16, 0, 0] as [number, number, number, number],
          },
        ]
      : []),
    {
      // O canvas não centraliza sozinho: a margem à esquerda põe a linha no
      // meio da página.
      canvas: [
        {
          type: "line",
          x1: 0,
          y1: 0,
          x2: SIGNATURE_LINE_WIDTH,
          y2: 0,
          lineWidth: 0.8,
        },
      ],
      margin: [(CONTENT_WIDTH - SIGNATURE_LINE_WIDTH) / 2, 48, 0, 4],
    },
    { text: clientName, alignment: "center" },
    {
      text: "Data: ____/____/________",
      alignment: "center",
      margin: [0, 8, 0, 0],
    },
  ],
});

const historySection = (
  questions: Question[],
  followUps: AnamnesisEntryView[],
): Content[] => {
  // O mapa de aplicação e as fotos ficam fora do histórico: estão na ficha,
  // com a data de cada item; o acompanhamento traz só a evolução.
  const mapIds = new Set(
    questions
      .filter((question) => ACCUMULATING_TYPES.has(question.type))
      .map((question) => question.id),
  );

  return [
    {
      text: "Acompanhamento do profissional",
      style: "section",
      pageBreak: "before",
    },
    {
      text: "Registro de controle profissional, anotado conforme a evolução do cliente. Não requer assinatura.",
      italics: true,
      fontSize: 9,
      margin: [0, 0, 0, 8],
    },
    ...(followUps.length === 0
      ? [{ text: "Nenhum acompanhamento registrado." } as Content]
      : followUps.map((entry): Content => {
          const answers = entry.answers.filter(
            (answer) => !mapIds.has(answer.questionId),
          );
          return {
            stack: [
              {
                text: `${formatDate(entry.consultationDate)} — ${authorOf(entry)}`,
                bold: true,
              },
              { text: entry.evolution ?? "", margin: [0, 2, 0, 4] },
              ...(answers.length > 0
                ? [
                    {
                      text: "Respostas atualizadas",
                      italics: true,
                      fontSize: 9,
                    },
                    ...answersOf(
                      questions,
                      { ...entry, answers },
                      { onlyAnswered: true, mapImage: null },
                    ),
                  ]
                : []),
            ],
            margin: [0, 0, 0, 12],
          };
        })),
  ];
};

/**
 * Definição do documento da ficha (pdfmake). Duas partes:
 * - a **ficha**, com as respostas do registro inicial, o termo de
 *   responsabilidade da versão (se houver) e a assinatura do cliente:
 *   é o que o cliente assina, por isso não traz as atualizações posteriores;
 * - o **histórico**, em página própria, com os acompanhamentos do profissional.
 * Função pura: tudo o que é texto vem pronto no `input`.
 */
export function buildAnamnesisPdf(
  input: AnamnesisPdfInput,
): TDocumentDefinitions {
  const {
    view,
    clinic,
    clinicLogo,
    client,
    issuedAt,
    timeZone,
    includeHistory,
    applicationMapImage,
    answerImages,
  } = input;
  const [initial, ...followUps] = view.entries;
  const questions = view.version.questions;
  // Último valor de cada mapa e de cada pergunta de fotos: os registros vêm em
  // ordem de data.
  const latestMaps = new Map<string, AnswerValue>();
  for (const entry of view.entries) {
    for (const answer of entry.answers) {
      const question = questions.find((item) => item.id === answer.questionId);
      if (question && ACCUMULATING_TYPES.has(question.type)) {
        latestMaps.set(answer.questionId, answer.value);
      }
    }
  }

  return {
    pageSize: "A4",
    pageMargins: [40, 56, 40, 48],
    defaultStyle: { font: "Roboto", fontSize: 10 },
    styles: {
      // Títulos na fonte do sistema (Plus Jakarta Sans); o corpo segue em Roboto.
      title: { font: "Jakarta", fontSize: 16, bold: true, alignment: "center" },
      section: {
        font: "Jakarta",
        fontSize: 12,
        bold: true,
        margin: [0, 10, 0, 6],
      },
    },
    info: { title: view.template.name },
    // A clínica identifica todas as páginas: com logo, só ela, centralizada (o
    // nome já está no bloco "Clínica"); sem logo, o nome no canto.
    header: clinicLogo
      ? {
          // Em stack, para o pdfmake centralizar a imagem na largura da página
          // (solta no cabeçalho, ela sai deslocada). A logo cabe numa caixa
          // fixa, qualquer que seja a proporção da imagem.
          stack: [{ image: clinicLogo, fit: [120, 30], alignment: "center" }],
          margin: [40, 16, 40, 0],
        }
      : {
          text: clinic.name,
          alignment: "right",
          fontSize: 8,
          margin: [40, 26, 40, 0],
        },
    footer: (currentPage, pageCount) => ({
      columns: [
        // A versão do modelo fica no rodapé, junto da emissão: é controle, não título.
        {
          text: `Emitido em ${formatDateTime(issuedAt, timeZone)} · Versão ${view.version.version}`,
        },
        { text: `Página ${currentPage} de ${pageCount}`, alignment: "right" },
      ],
      fontSize: 8,
      margin: [40, 0, 40, 0],
    }),
    content: [
      // O título é o nome da ficha (o modelo), como a clínica o chama.
      { text: view.template.name, style: "title", margin: [0, 0, 0, 8] },
      // A clínica aparece só no cabeçalho (logo ou nome): no corpo, os dados
      // do cliente.
      { text: "Dados do cliente", style: "section" },
      detailsTable(client),
      divider(),
      {
        text: `Consulta de ${formatDate(initial.consultationDate)} — ${authorOf(initial)}`,
        italics: true,
        margin: [0, 0, 0, 6],
      },
      ...answersOf(questions, initial, {
        onlyAnswered: false,
        mapImage: applicationMapImage,
        latestMaps,
        images: answerImages,
      }),
      signatureBlock(client.name, view.version.responsibilityTerm),
      ...(includeHistory ? historySection(questions, followUps) : []),
    ],
  };
}
