import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
  AnswerableQuestion,
  resolveAnswers,
  validateAnswerValue,
} from "./anamnesis-answer-rules";

const question = (
  overrides: Partial<AnswerableQuestion> = {},
): AnswerableQuestion => ({
  id: "q1",
  label: "Pergunta",
  type: "SHORT_TEXT",
  isRequired: false,
  options: [],
  detailLabel: null,
  ...overrides,
});

const messageOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).message;
  }
  return undefined;
};

describe("validateAnswerValue", () => {
  const choices = ["Corrida", "Natação"];

  it.each([
    ["SHORT_TEXT", {}, "Ana"],
    ["LONG_TEXT", {}, "Texto longo"],
    ["SINGLE_CHOICE", { options: choices }, "Corrida"],
    ["MULTIPLE_CHOICE", { options: choices }, ["Corrida", "Natação"]],
    ["NUMBER", {}, 72.5],
    ["NUMBER", {}, 0],
    ["DATE", {}, "2026-10-27"],
    ["SCALE", {}, 0],
    ["SCALE", {}, 10],
    ["YES_NO", {}, { answer: false }],
    ["YES_NO", { detailLabel: "Qual?" }, { answer: true, detail: "Dipirona" }],
    ["YES_NO", { detailLabel: "Qual?" }, { answer: true }],
  ] as const)("aceita %s com %j", (type, extra, value) => {
    expect(validateAnswerValue(question({ type, ...extra }), value)).toEqual(
      value,
    );
  });

  it.each([
    ["SHORT_TEXT", {}, ""],
    ["SHORT_TEXT", {}, "   "],
    ["SHORT_TEXT", {}, 5],
    ["LONG_TEXT", {}, "a".repeat(5001)],
    ["SINGLE_CHOICE", { options: choices }, "Outra"],
    ["SINGLE_CHOICE", { options: choices }, ["Corrida"]],
    ["MULTIPLE_CHOICE", { options: choices }, []],
    ["MULTIPLE_CHOICE", { options: choices }, "Corrida"],
    ["MULTIPLE_CHOICE", { options: choices }, ["Corrida", "Corrida"]],
    ["MULTIPLE_CHOICE", { options: choices }, ["Outra"]],
    ["NUMBER", {}, "10"],
    ["NUMBER", {}, Infinity],
    ["NUMBER", {}, null],
    ["DATE", {}, "2026-02-30"],
    ["DATE", {}, 20261027],
    ["SCALE", {}, 11],
    ["SCALE", {}, -1],
    ["SCALE", {}, 5.5],
    ["YES_NO", {}, true],
    ["YES_NO", {}, { answer: "sim" }],
    ["YES_NO", {}, { answer: true, extra: 1 }],
    ["YES_NO", {}, { answer: true, detail: "Qual" }],
    ["YES_NO", { detailLabel: "Qual?" }, { answer: false, detail: "x" }],
    ["YES_NO", { detailLabel: "Qual?" }, { answer: true, detail: "" }],
  ] as const)("recusa %s com %j", (type, extra, value) => {
    expect(
      messageOf(() => validateAnswerValue(question({ type, ...extra }), value)),
    ).toContain('Resposta da pergunta "Pergunta"');
  });

  it("aceita texto com exatamente 5.000 caracteres", () => {
    expect(() =>
      validateAnswerValue(question(), "a".repeat(5000)),
    ).not.toThrow();
  });
});

describe("resolveAnswers", () => {
  const questions = [
    question({ id: "q1", label: "Alergia", type: "YES_NO", isRequired: true }),
    question({ id: "q2", label: "Dor", type: "SCALE" }),
    question({ id: "q3", label: "Queixa", isRequired: true }),
  ];

  it("devolve as respostas validadas", () => {
    expect(
      resolveAnswers(
        questions,
        [
          { questionId: "q1", value: { answer: false } },
          { questionId: "q3", value: "Dor lombar" },
        ],
        { requireAll: true },
      ),
    ).toEqual([
      { questionId: "q1", value: { answer: false } },
      { questionId: "q3", value: "Dor lombar" },
    ]);
  });

  it("no registro inicial, lista as obrigatórias sem resposta", () => {
    expect(
      messageOf(() =>
        resolveAnswers(questions, [{ questionId: "q2", value: 3 }], {
          requireAll: true,
        }),
      ),
    ).toBe('Perguntas obrigatórias sem resposta: "Alergia", "Queixa"');
  });

  it("no acompanhamento, aceita só as perguntas que mudaram", () => {
    expect(
      resolveAnswers(questions, [{ questionId: "q2", value: 3 }], {
        requireAll: false,
      }),
    ).toEqual([{ questionId: "q2", value: 3 }]);
    expect(resolveAnswers(questions, [], { requireAll: false })).toEqual([]);
  });

  it("recusa pergunta de outra ficha e pergunta repetida", () => {
    expect(
      messageOf(() =>
        resolveAnswers(questions, [{ questionId: "outra", value: 1 }], {
          requireAll: false,
        }),
      ),
    ).toContain("não pertence a esta ficha");
    expect(
      messageOf(() =>
        resolveAnswers(
          questions,
          [
            { questionId: "q2", value: 1 },
            { questionId: "q2", value: 2 },
          ],
          { requireAll: false },
        ),
      ),
    ).toContain('"Dor" foi respondida mais de uma vez');
  });

  it("valida o valor pelo tipo da pergunta", () => {
    expect(
      messageOf(() =>
        resolveAnswers(questions, [{ questionId: "q2", value: 11 }], {
          requireAll: false,
        }),
      ),
    ).toContain("de 0 a 10");
  });
});

describe("validateAnswerValue: mapa de aplicação", () => {
  const map = (overrides: Partial<AnswerableQuestion> = {}) =>
    question({ type: "APPLICATION_MAP", label: "Pontos", ...overrides });
  const point = {
    x: 41.256,
    y: 33.8,
    region: " Corrugador E ",
    dose: 6,
    unit: "U",
    via: "IM",
    color: "#EF4444",
    date: "2026-12-08",
  };

  it("aceita os pontos, arredonda a posição e limpa a região", () => {
    expect(validateAnswerValue(map(), { points: [point] })).toEqual({
      points: [{ ...point, x: 41.26, region: "Corrugador E" }],
    });
  });

  it.each([
    ["sem pontos", { points: [] }, "informe ao menos um ponto"],
    ["lista solta", [point], 'informe { "points": [...] }'],
    [
      "chave extra no objeto",
      { points: [point], figure: "x" },
      'informe { "points": [...] }',
    ],
    ["chave extra no ponto", { points: [{ ...point, note: "a" }] }, "ponto 1"],
    [
      "x fora de 0 a 100",
      { points: [{ ...point, x: 100.01 }] },
      "ponto 1: posição inválida",
    ],
    [
      "y não numérico",
      { points: [{ ...point, y: Number.NaN }] },
      "ponto 1: posição inválida",
    ],
    [
      "região vazia",
      { points: [{ ...point, region: "   " }] },
      "ponto 1: informe a região",
    ],
    [
      "região longa",
      { points: [{ ...point, region: "a".repeat(101) }] },
      "ponto 1: a região aceita até 100 caracteres",
    ],
    [
      "dose zero",
      { points: [{ ...point, dose: 0 }] },
      "ponto 1: informe a dose",
    ],
    [
      "dose acima do limite",
      { points: [{ ...point, dose: 10000 }] },
      "ponto 1: informe a dose",
    ],
    [
      "dose com 3 casas",
      { points: [{ ...point, dose: 1.555 }] },
      "ponto 1: informe a dose",
    ],
    [
      "unidade inválida",
      { points: [{ ...point, unit: "mg" }] },
      "ponto 1: unidade",
    ],
    ["via inválida", { points: [{ ...point, via: "IV" }] }, "ponto 1: via"],
    [
      "cor fora da paleta",
      { points: [{ ...point, color: "#000000" }] },
      "ponto 1: cor",
    ],
    [
      "sem data",
      { points: [{ ...point, date: undefined }] },
      "ponto 1: data inválida",
    ],
    [
      "data inexistente",
      { points: [{ ...point, date: "2026-02-30" }] },
      "ponto 1: data inválida",
    ],
  ])("recusa %s", (_, value, reason) => {
    expect(messageOf(() => validateAnswerValue(map(), value))).toContain(
      reason,
    );
  });

  it("cita o número do ponto com problema", () => {
    expect(
      messageOf(() =>
        validateAnswerValue(map(), {
          points: [point, { ...point, via: "IV" }],
        }),
      ),
    ).toContain('Resposta da pergunta "Pontos": ponto 2: via');
  });

  it("recusa mais de 100 pontos", () => {
    const points = Array.from({ length: 101 }, () => point);
    expect(messageOf(() => validateAnswerValue(map(), { points }))).toContain(
      "até 100 pontos",
    );
  });

  it("aceita o histórico do ponto (aplicações anteriores, em ordem de data)", () => {
    const history = [
      { date: "2026-11-20", dose: 4, unit: "U", via: "ID" },
      { date: "2026-12-01", dose: 5, unit: "U", via: "IM" },
    ];
    const result = validateAnswerValue(map(), {
      points: [{ ...point, history }],
    }) as { points: { history?: unknown }[] };
    expect(result.points[0].history).toEqual(history);
  });

  it("histórico vazio não é guardado", () => {
    const result = validateAnswerValue(map(), {
      points: [{ ...point, history: [] }],
    }) as { points: object[] };
    expect(result.points[0]).not.toHaveProperty("history");
  });

  it.each([
    ["não é lista", { date: "2026-12-01", dose: 4, unit: "U", via: "ID" }],
    ["dose inválida", [{ date: "2026-12-01", dose: 0, unit: "U", via: "ID" }]],
    [
      "campo a mais",
      [{ date: "2026-12-01", dose: 4, unit: "U", via: "ID", region: "x" }],
    ],
    ["data inválida", [{ date: "2026-02-31", dose: 4, unit: "U", via: "ID" }]],
  ])("recusa histórico inválido (%s)", (_, history) => {
    expect(
      messageOf(() =>
        validateAnswerValue(map(), { points: [{ ...point, history }] }),
      ),
    ).toContain("ponto 1: histórico inválido");
  });

  it("recusa histórico fora da ordem de data ou depois da aplicação atual", () => {
    const item = (date: string) => ({ date, dose: 4, unit: "U", via: "ID" });
    const message = "ponto 1: o histórico deve seguir a ordem das datas";
    expect(
      messageOf(() =>
        validateAnswerValue(map(), {
          points: [
            { ...point, history: [item("2026-12-01"), item("2026-11-01")] },
          ],
        }),
      ),
    ).toContain(message);
    expect(
      messageOf(() =>
        validateAnswerValue(map(), {
          points: [{ ...point, history: [item("2026-12-09")] }],
        }),
      ),
    ).toContain(message);
  });

  it("aceita a cor em minúsculas e guarda em maiúsculas; aceita dose com 2 casas", () => {
    const result = validateAnswerValue(map(), {
      points: [{ ...point, color: "#ef4444", dose: 1.25, unit: "ml" }],
    }) as { points: { color: string; dose: number }[] };
    expect(result.points[0].color).toBe("#EF4444");
    expect(result.points[0].dose).toBe(1.25);
  });
});
