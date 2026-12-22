import { describe, expect, it } from "vitest";
import {
  collectPlaceholders,
  validateTermBody,
  validateTermFields,
} from "./term-content-rules";

const text = (value: string, marks?: { type: string }[]) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const variable = (key: string) => ({
  type: "placeholder",
  attrs: { source: "variable", key },
});
const field = (key: string) => ({
  type: "placeholder",
  attrs: { source: "field", key },
});
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
const doc = (...content: unknown[]) => ({ type: "doc", content });

const validDoc = () =>
  doc(
    { type: "heading", attrs: { level: 2 }, content: [text("Termo")] },
    paragraph(
      text("Eu, "),
      variable("client.name"),
      text(" autorizo ", [{ type: "bold" }, { type: "italic" }]),
      { type: "hardBreak" },
      field("f_retorno"),
    ),
    {
      type: "orderedList",
      attrs: { start: 1, type: null },
      content: [{ type: "listItem", content: [paragraph(text("Um"))] }],
    },
    {
      type: "bulletList",
      content: [{ type: "listItem", content: [paragraph(text("Dois"))] }],
    },
  );

const nested = (levels: number): unknown => {
  let inner: unknown = paragraph(text("x"));
  for (let i = 0; i < levels; i++) {
    inner = {
      type: "bulletList",
      content: [{ type: "listItem", content: [inner] }],
    };
  }
  return doc(inner);
};

describe("validateTermBody", () => {
  it("aceita o texto válido e devolve o mesmo objeto", () => {
    const body = validDoc();
    expect(validateTermBody(body)).toBe(body);
  });

  it("recusa nó desconhecido", () => {
    expect(() => validateTermBody(doc({ type: "image" }))).toThrow(
      "O texto do documento está em um formato inválido",
    );
  });

  it("recusa marca desconhecida", () => {
    expect(() =>
      validateTermBody(doc(paragraph(text("a", [{ type: "link" }])))),
    ).toThrow("O texto do documento está em um formato inválido");
  });

  it("recusa heading de nível 1", () => {
    expect(() =>
      validateTermBody(
        doc({ type: "heading", attrs: { level: 1 }, content: [text("a")] }),
      ),
    ).toThrow("O texto do documento está em um formato inválido");
  });

  it("aceita attrs vazio em parágrafo e listItem", () => {
    const body = doc(
      { type: "paragraph", attrs: {}, content: [text("a")] },
      {
        type: "bulletList",
        content: [
          { type: "listItem", attrs: {}, content: [paragraph(text("b"))] },
        ],
      },
    );
    expect(validateTermBody(body)).toBe(body);
  });

  it("recusa attrs com chave não prevista", () => {
    expect(() =>
      validateTermBody(
        doc({
          type: "paragraph",
          attrs: { textAlign: "left" },
          content: [text("a")],
        }),
      ),
    ).toThrow("O texto do documento está em um formato inválido");
  });

  it("recusa texto só com parágrafos vazios", () => {
    expect(() =>
      validateTermBody(doc(paragraph(), paragraph(text("  ")))),
    ).toThrow("O texto do documento está vazio");
  });

  it("recusa variável fora da lista", () => {
    expect(() =>
      validateTermBody(doc(paragraph(variable("client.salary")))),
    ).toThrow("O texto usa um dado que não existe: client.salary");
  });

  it("recusa JSON acima de 100 000 caracteres", () => {
    expect(() =>
      validateTermBody(doc(paragraph(text("a".repeat(100_001))))),
    ).toThrow("O texto do documento é grande demais");
  });

  it("aceita listas aninhadas em três níveis", () => {
    const item = (...content: unknown[]) => ({ type: "listItem", content });
    const list = (...items: unknown[]) => ({
      type: "orderedList",
      content: items,
    });
    const body = doc(
      list(
        item(
          paragraph(text("a")),
          list(item(paragraph(text("b")), list(item(paragraph(text("c")))))),
        ),
      ),
    );
    expect(() => validateTermBody(body)).not.toThrow();
  });

  it("recusa listas aninhadas além da profundidade 16", () => {
    // Cada nível de lista soma 2 (lista + item); doc e parágrafo+texto somam 3.
    expect(() => validateTermBody(nested(6))).not.toThrow();
    expect(() => validateTermBody(nested(7))).toThrow(
      "O texto do documento está em um formato inválido",
    );
  });

  it("recusa título dentro de item de lista (contrato com o editor)", () => {
    const body = doc({
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            paragraph(text("a")),
            { type: "heading", attrs: { level: 2 }, content: [text("b")] },
          ],
        },
      ],
    });
    expect(() => validateTermBody(body)).toThrow(
      "O texto do documento está em um formato inválido",
    );
  });
});

describe("collectPlaceholders", () => {
  it("separa variáveis e campos", () => {
    const result = collectPlaceholders(validateTermBody(validDoc()));
    expect([...result.variables]).toEqual(["client.name"]);
    expect([...result.fields]).toEqual(["f_retorno"]);
  });
});

describe("validateTermFields", () => {
  it("recusa campo do texto que não existe", () => {
    expect(() => validateTermFields([], new Set(["f_x"]))).toThrow(
      "O texto usa um campo que não existe: f_x",
    );
  });

  it("recusa rótulos repetidos ignorando acento e maiúsculas", () => {
    expect(() =>
      validateTermFields(
        [
          { key: "a", label: "Data do retorno" },
          { key: "b", label: "data do RETORNO" },
        ],
        new Set(["a", "b"]),
      ),
    ).toThrow('Já existe um campo chamado "data do RETORNO"');
  });

  it("recusa campo que não aparece no texto", () => {
    expect(() =>
      validateTermFields([{ key: "p", label: "Produto" }], new Set()),
    ).toThrow('O campo "Produto" não aparece no texto');
  });

  it("aceita campos consistentes com o texto", () => {
    expect(() =>
      validateTermFields([{ key: "p", label: "Produto" }], new Set(["p"])),
    ).not.toThrow();
  });
});
