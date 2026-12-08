import { describe, expect, it } from "vitest";
import { buildAnamnesisPdf } from "./anamnesis-pdf-document";
import type { AnamnesisView } from "./anamnesis.service";

const questions = [
  {
    id: "q1",
    position: 1,
    label: "Tem alergia?",
    helpText: "Inclui medicamentos",
    type: "YES_NO",
    isRequired: true,
    options: [],
    detailLabel: "Qual?",
  },
  {
    id: "q2",
    position: 2,
    label: "Nível de dor",
    helpText: null,
    type: "SCALE",
    isRequired: false,
    options: [],
    detailLabel: null,
  },
  {
    id: "q3",
    position: 3,
    label: "Esportes",
    helpText: null,
    type: "SHORT_TEXT",
    isRequired: false,
    options: [],
    detailLabel: null,
  },
] as AnamnesisView["version"]["questions"];

const entry = (overrides: Record<string, unknown>) => ({
  id: "e",
  kind: "INITIAL",
  consultationDate: new Date("2026-10-20T00:00:00Z"),
  appointmentId: null,
  evolution: null,
  authorUser: { id: "u1", name: "Admin" },
  authorProfessional: { id: "p1", name: "Dra. Paula" },
  createdAt: new Date("2026-10-20T12:00:00Z"),
  answers: [],
  ...overrides,
});

const view = {
  id: "anamnesis-1",
  createdAt: new Date("2026-10-20T12:00:00Z"),
  client: { id: "c1", name: "Joana" },
  template: { id: "t1", name: "Fisioterapia" },
  version: { id: "v1", version: 2, responsibilityTerm: null, questions },
  current: [],
  entries: [
    entry({
      answers: [
        { questionId: "q1", value: { answer: true, detail: "Dipirona" } },
        { questionId: "q2", value: 7 },
      ],
    }),
    entry({
      id: "e2",
      kind: "FOLLOW_UP",
      consultationDate: new Date("2026-10-25T00:00:00Z"),
      evolution: "Dor reduzida após as sessões",
      authorProfessional: null,
      answers: [{ questionId: "q2", value: 2 }],
    }),
  ],
} as unknown as AnamnesisView;

const input = {
  view,
  clinic: {
    name: "Clínica Bem Estar",
    details: [["CPF/CNPJ", "11.222.333/0001-81"]] as [string, string][],
  },
  client: {
    name: "Joana Souza",
    details: [
      ["Nome", "Joana Souza"],
      ["Idade", "36 anos"],
      ["CPF", null],
    ] as [string, string | null][],
  },
  issuedAt: new Date("2026-10-27T15:00:00Z"),
  timeZone: "America/Sao_Paulo",
  includeHistory: true,
  applicationMapImage: "data:image/jpeg;base64,AAAA",
};

// A definição é um objeto aninhado: o texto todo pode ser conferido pelo JSON.
const textOf = (definition: object) => JSON.stringify(definition);

describe("buildAnamnesisPdf", () => {
  it("a ficha traz as respostas do registro inicial, não as atualizações", () => {
    const text = textOf(buildAnamnesisPdf(input));

    // O detalhe do sim vem abaixo da resposta, com a pergunta auxiliar em negrito.
    expect(text).toContain(
      '{"text":"Sim","margin":[0,2,0,0]},{"text":"Qual?","bold":true,"margin":[0,4,0,0]},{"text":"Dipirona"',
    );
    expect(text).not.toContain("?:");
    expect(text).toContain("7 de 10");
    // Pergunta sem resposta aparece com traço.
    expect(text).toContain("—");
    // A resposta atualizada (2) só aparece no histórico, não como valor da ficha.
    const content = buildAnamnesisPdf({ ...input, includeHistory: false });
    expect(textOf(content)).not.toContain("2 de 10");
  });

  it("traz os dados do cliente e o modelo, sem os dados da clínica, e omite dados ausentes", () => {
    const definition = buildAnamnesisPdf(input);
    const text = textOf(definition.content as object);

    expect(text).toContain("Dados do cliente");
    expect(text).not.toContain('"Clínica"');
    expect(text).not.toContain("11.222.333/0001-81");
    expect(text).toContain("Joana Souza");
    expect(text).toContain("36 anos");
    // O título é o nome do modelo; a versão vai para o rodapé.
    expect(text).toContain('{"text":"Fisioterapia","style":"title"');
    expect(text).not.toContain("Ficha de anamnese");
    expect(text).not.toContain("versão 2");
    // O CPF ausente não vira linha vazia na tabela.
    expect(text).not.toContain('"CPF"');
  });

  it("tem só a assinatura do cliente, com o nome dele", () => {
    const text = textOf(buildAnamnesisPdf(input));

    expect(text).toContain('{"text":"Joana Souza","alignment":"center"}');
    expect(text).not.toContain("Assinatura do");
  });

  it("o termo de responsabilidade, se houver, vem justificado logo acima da assinatura", () => {
    const term = "Declaro que as informações acima são verdadeiras.";
    const withTerm = buildAnamnesisPdf({
      ...input,
      view: { ...view, version: { ...view.version, responsibilityTerm: term } },
    });
    const text = textOf(withTerm);

    expect(text).toContain(`{"text":"${term}","alignment":"justify"`);
    // O termo e a assinatura estão no mesmo bloco, que não se divide.
    expect(text.indexOf(term)).toBeLessThan(
      text.indexOf('{"text":"Joana Souza","alignment":"center"}'),
    );
    expect(textOf(buildAnamnesisPdf(input))).not.toContain("justify");
  });

  it("a pergunta e a resposta não se separam entre páginas, salvo resposta muito longa", () => {
    const blocks = (answer: string) =>
      (
        buildAnamnesisPdf({
          ...input,
          includeHistory: false,
          view: {
            ...view,
            entries: [
              {
                ...view.entries[0],
                answers: [{ questionId: "q3", value: answer }],
              },
            ],
          },
        }).content as { unbreakable?: boolean; stack?: { text?: string }[] }[]
      ).find((block) => block.stack?.[0]?.text === "Esportes");

    expect(blocks("Corrida")?.unbreakable).toBe(true);
    expect(blocks("a".repeat(1201))?.unbreakable).toBe(false);
  });

  it("o histórico vem em página própria, com autor, evolução e respostas atualizadas", () => {
    const definition = buildAnamnesisPdf(input);
    const text = textOf(definition);

    expect(text).toContain('"pageBreak":"before"');
    expect(text).toContain("Acompanhamento do profissional");
    expect(text).toContain("25/10/2026 — Admin");
    expect(text).toContain("Dor reduzida após as sessões");
    expect(text).toContain("2 de 10");
    // Só as perguntas alteradas entram no acompanhamento.
    expect(text.match(/Respostas atualizadas/g)).toHaveLength(1);
  });

  it("sem includeHistory, imprime só a ficha", () => {
    const text = textOf(buildAnamnesisPdf({ ...input, includeHistory: false }));

    expect(text).not.toContain("Acompanhamento do profissional");
    expect(text).not.toContain("Dor reduzida");
  });

  it("sem acompanhamentos, informa que não há registros", () => {
    const text = textOf(
      buildAnamnesisPdf({
        ...input,
        view: { ...view, entries: [view.entries[0]] },
      }),
    );

    expect(text).toContain("Nenhum acompanhamento registrado.");
  });

  it("o cabeçalho leva só a logo, centralizada, quando há e só o nome quando não há", () => {
    const header = (clinicLogo?: string) =>
      textOf(buildAnamnesisPdf({ ...input, clinicLogo }).header as object);

    const withLogo = header("data:image/png;base64,AAAA");
    expect(withLogo).toContain('"image":"data:image/png;base64,AAAA"');
    expect(withLogo).toContain('"alignment":"center"');
    expect(withLogo).not.toContain("Clínica Bem Estar");
    expect(header()).not.toContain('"image"');
    expect(header()).toContain("Clínica Bem Estar");
  });

  it("o rodapé tem a emissão no fuso da empresa e a paginação", () => {
    const { footer } = buildAnamnesisPdf(input);
    const footerContent = (footer as (page: number, total: number) => object)(
      2,
      5,
    );

    expect(textOf(footerContent)).toContain(
      "Emitido em 27/10/2026 12:00 · Versão 2",
    );
    expect(textOf(footerContent)).toContain("Página 2 de 5");
  });
});

describe("buildAnamnesisPdf: mapa de aplicação", () => {
  const mapQuestion = {
    id: "qm",
    position: 1,
    label: "Pontos de aplicação",
    helpText: null,
    type: "APPLICATION_MAP",
    isRequired: true,
    options: [],
    detailLabel: null,
  };
  const points = [
    {
      x: 50,
      y: 25,
      region: "Corrugador E",
      dose: 6,
      unit: "U",
      via: "IM",
      color: "#EF4444",
      date: "2026-10-20",
    },
    {
      x: 10,
      y: 80,
      region: "Mentoniano",
      dose: 1.5,
      unit: "ml",
      via: "SC",
      color: "#2563EB",
      date: "2026-10-20",
    },
  ];
  const mapInput = {
    ...input,
    includeHistory: false,
    view: {
      ...view,
      version: { ...view.version, questions: [mapQuestion] },
      entries: [
        {
          ...view.entries[0],
          answers: [{ questionId: "qm", value: { points } }],
        },
      ],
    } as unknown as AnamnesisView,
  };
  const block = () =>
    (
      buildAnamnesisPdf(mapInput).content as {
        unbreakable?: boolean;
        stack?: { text?: string }[];
      }[]
    ).find((item) => item.stack?.[0]?.text === "Pontos de aplicação");

  it("a resposta é a imagem com os pontos por cima e a tabela, num bloco que não se divide", () => {
    const answer = block();
    expect(answer?.unbreakable).toBe(true);
    const text = JSON.stringify(answer);
    expect(text).toContain('"image":"data:image/jpeg;base64,AAAA","width":200');
    // Altura da imagem na página: 200 * 553 / 428 = 258,41 pt.
    expect(text).toContain('"relativePosition":{"x":0,"y":-258.41}');
    // Os círculos na posição em % da imagem e na cor de cada ponto.
    expect(text).toContain('"type":"ellipse","x":100,"y":64.6');
    expect(text).toContain('"color":"#EF4444"');
    expect(text).toContain('"type":"ellipse","x":20,"y":206.73');
    expect(text).toContain('"color":"#2563EB"');
  });

  it("a tabela traz região, dose com unidade e via, e o total por unidade", () => {
    const text = JSON.stringify(block());
    expect(text).toContain('"Corrugador E"');
    expect(text).toContain('"6 U"');
    expect(text).toContain('"1,5 ml"');
    expect(text).toContain('"SC"');
    expect(text).toContain('"6 U · 1,5 ml"');
  });

  it("os grupos seguem a ordem das datas, mesmo com pontos marcados fora de ordem", () => {
    const outOfOrder = {
      ...mapInput,
      view: {
        ...mapInput.view,
        entries: [
          {
            ...mapInput.view.entries[0],
            answers: [
              {
                questionId: "qm",
                value: {
                  points: [
                    { ...points[0], date: "2026-10-20" },
                    { ...points[1], date: "2026-10-05" },
                  ],
                },
              },
            ],
          },
        ],
      } as unknown as AnamnesisView,
    };
    const text = JSON.stringify(
      (
        buildAnamnesisPdf(outOfOrder).content as {
          stack?: { text?: string }[];
        }[]
      ).find((item) => item.stack?.[0]?.text === "Pontos de aplicação"),
    );
    expect(text.indexOf("05/10/2026")).toBeLessThan(text.indexOf("20/10/2026"));
  });

  it("a tabela é agrupada pela data da aplicação, sem subtotal (o total fica só no fim)", () => {
    const text = JSON.stringify(block());
    expect(text).toContain('{"text":"20/10/2026","bold":true,"colSpan":3}');
    // "6 U · 1,5 ml" só uma vez: na Dose total.
    expect(text.split('"6 U · 1,5 ml"')).toHaveLength(2);
  });

  it("embaixo da região, as aplicações anteriores do ponto, da mais recente para a mais antiga", () => {
    const withHistory = {
      ...mapInput,
      view: {
        ...mapInput.view,
        entries: [
          {
            ...mapInput.view.entries[0],
            answers: [
              {
                questionId: "qm",
                value: {
                  points: [
                    {
                      ...points[0],
                      history: [
                        { date: "2026-08-01", dose: 4, unit: "U", via: "ID" },
                        {
                          date: "2026-09-10",
                          dose: 1.5,
                          unit: "ml",
                          via: "SC",
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        ],
      } as unknown as AnamnesisView,
    };
    const text = JSON.stringify(
      (
        buildAnamnesisPdf(withHistory).content as {
          stack?: { text?: string }[];
        }[]
      ).find((item) => item.stack?.[0]?.text === "Pontos de aplicação"),
    );
    expect(text).toContain(
      "Antes: 10/09/2026 · 1,5 ml · SC; 01/08/2026 · 4 U · ID",
    );
  });

  it("o mapa da ficha traz todos os pontos (também os de acompanhamentos); o histórico não mostra o mapa", () => {
    const retouch = {
      ...points[0],
      x: 70,
      region: "Retoque corrugador",
      dose: 2,
      date: "2026-10-25",
    };
    const definition = buildAnamnesisPdf({
      ...mapInput,
      includeHistory: true,
      view: {
        ...mapInput.view,
        entries: [
          mapInput.view.entries[0],
          {
            ...view.entries[1],
            answers: [
              { questionId: "qm", value: { points: [...points, retouch] } },
            ],
          },
        ],
      } as unknown as AnamnesisView,
    });
    const text = JSON.stringify(definition.content);
    const cut = text.indexOf("Acompanhamento do profissional");
    const ficha = text.slice(0, cut);
    const history = text.slice(cut);

    // Na ficha: o ponto do retoque no rosto e na lista, no grupo da data dele.
    expect(ficha).toContain('"type":"ellipse","x":140');
    expect(ficha).toContain('"Retoque corrugador"');
    expect(ficha).toContain('{"text":"25/10/2026","bold":true,"colSpan":3}');
    expect(ficha).toContain('"8 U · 1,5 ml"');
    // No histórico: só a evolução; o mapa não aparece (nem o resumo, nem o
    // título "Respostas atualizadas" quando só o mapa mudou).
    expect(history).toContain(JSON.stringify(view.entries[1].evolution));
    expect(history).not.toContain("Pontos de aplicação");
    expect(history).not.toContain("ponto adicionado");
    expect(history).not.toContain("Respostas atualizadas");
    expect(history).not.toContain('"Retoque corrugador"');
  });
});

describe("buildAnamnesisPdf: pergunta Imagem", () => {
  const imageQuestion = {
    id: "qi",
    position: 1,
    label: "Fotos do tratamento",
    helpText: null,
    type: "IMAGE",
    isRequired: false,
    options: [],
    detailLabel: null,
  };
  const photo = (id: string, date: string, caption?: string) => ({
    id,
    date,
    ...(caption && { caption }),
  });
  const first = [
    photo("i1", "2026-10-20", "Frente"),
    photo("i2", "2026-10-20"),
    photo("i3", "2026-10-20", "Perfil E"),
    photo("i4", "2026-10-20"),
    photo("i5", "2026-10-20", "Perfil D"),
  ];
  const later = photo("i6", "2026-10-25", "Depois");
  const thumbs = new Map(
    ["i1", "i2", "i3", "i4", "i5", "i6"].map((id) => [
      id,
      `data:image/jpeg;base64,${id}`,
    ]),
  );
  const imageInput = (followUpImages: unknown[] | null, images = thumbs) => ({
    ...input,
    answerImages: images,
    view: {
      ...view,
      version: { ...view.version, questions: [imageQuestion] },
      entries: [
        {
          ...view.entries[0],
          answers: [{ questionId: "qi", value: { images: first } }],
        },
        ...(followUpImages
          ? [
              {
                ...view.entries[1],
                answers: [
                  { questionId: "qi", value: { images: followUpImages } },
                ],
              },
            ]
          : []),
      ],
    } as unknown as AnamnesisView,
  });
  const fichaText = (definition: object) => {
    const text = JSON.stringify((definition as { content: unknown }).content);
    return text.slice(0, text.indexOf("Acompanhamento do profissional"));
  };

  it("agrupa por data, em ordem, com a data em negrito e miniaturas de 248 pt em linhas de 2", () => {
    const ficha = fichaText(buildAnamnesisPdf(imageInput([...first, later])));

    expect(ficha).toContain('"Fotos do tratamento"');
    const d1 = ficha.indexOf('{"text":"20/10/2026","bold":true');
    const d2 = ficha.indexOf('{"text":"25/10/2026","bold":true');
    expect(d1).toBeGreaterThan(-1);
    expect(d2).toBeGreaterThan(d1);
    expect(ficha).toContain(
      '"image":"data:image/jpeg;base64,i1","width":248,"height":248',
    );
    // 5 fotos em 20/10: duas linhas de 2 e uma de 1.
    const rows = ficha.match(/"columns":\[/g) ?? [];
    expect(rows.length).toBe(4);
    const firstRow = ficha.split('"columns":[')[1];
    expect(firstRow).toContain("base64,i2");
    expect(firstRow).not.toContain("base64,i3");
    expect(ficha.indexOf("base64,i5")).toBeGreaterThan(
      ficha.indexOf("base64,i4"),
    );
    // Legenda embaixo da foto; sem legenda, nada de texto vazio.
    expect(ficha).toContain('"Perfil D"');
    expect(ficha).not.toContain('"text":""');
  });

  it("cantos arredondados: máscara branca por cima de cada miniatura", () => {
    const ficha = fichaText(buildAnamnesisPdf(imageInput(null)));
    expect(ficha).toContain('"relativePosition":{"x":0,"y":-248}');
    expect(ficha).toContain('"type":"polyline"');
    expect(ficha).toContain('"color":"#ffffff"');
  });

  it("foto sem miniatura (arquivo sumiu) é omitida sem quebrar o PDF", () => {
    const partial = new Map(thumbs);
    partial.delete("i2");
    const ficha = fichaText(buildAnamnesisPdf(imageInput(null, partial)));
    expect(ficha).not.toContain("base64,i2");
    expect(ficha).toContain("base64,i3");
  });

  it("a ficha mostra as fotos do último registro; o histórico não mostra a pergunta Imagem", () => {
    const text = JSON.stringify(
      buildAnamnesisPdf(imageInput([...first, later])).content,
    );
    const cut = text.indexOf("Acompanhamento do profissional");
    expect(text.slice(0, cut)).toContain("base64,i6");
    const history = text.slice(cut);
    expect(history).not.toContain("Fotos do tratamento");
    expect(history).not.toContain("base64,");
    expect(history).not.toContain("Respostas atualizadas");
  });
});
