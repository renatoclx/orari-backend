import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
  ImageAnswer,
  buildImageAnswer,
  validateImageAnswer,
} from "./image-answer-rules";

const fail = (reason: string): never => {
  throw new BadRequestException(reason);
};
const messageOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  return "";
};
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("validateImageAnswer", () => {
  it("aceita as fotos e apara a legenda; legenda vazia some", () => {
    expect(
      validateImageAnswer(
        {
          images: [
            { id: id(1), caption: "  Antes  " },
            { id: id(2), caption: "   " },
            { id: id(3), date: "2026-12-01" },
          ],
        },
        fail,
      ),
    ).toEqual({
      images: [{ id: id(1), caption: "Antes" }, { id: id(2) }, { id: id(3) }],
    });
  });

  it.each([
    ["sem fotos", { images: [] }, "informe ao menos uma foto"],
    ["formato", [{ id: id(1) }], 'informe { "images": [...] }'],
    [
      "21 fotos",
      { images: Array.from({ length: 21 }, (_, n) => ({ id: id(n) })) },
      "até 20 fotos",
    ],
    [
      "repetida",
      { images: [{ id: id(1) }, { id: id(1) }] },
      "as fotos não podem se repetir",
    ],
    [
      "legenda longa",
      { images: [{ id: id(1), caption: "x".repeat(201) }] },
      "foto 1: a legenda aceita até 200 caracteres",
    ],
    ["id inválido", { images: [{ id: "abc" }] }, "foto 1: foto inválida"],
    [
      "chave extra",
      { images: [{ id: id(1), url: "x" }] },
      "foto 1: campo não aceito",
    ],
  ])("recusa (%s)", (_, value, message) => {
    expect(messageOf(() => validateImageAnswer(value, fail))).toContain(
      message,
    );
  });
});

describe("buildImageAnswer", () => {
  const none = new Set<string>();
  const previous: ImageAnswer = {
    images: [
      { id: id(1), caption: "Antes", date: "2026-12-01" },
      { id: id(2), date: "2026-12-01" },
    ],
  };
  const build =
    (
      images: { id: string; caption?: string }[],
      before?: ImageAnswer,
      removed = none,
    ) =>
    () =>
      buildImageAnswer("Fotos", { images }, "2026-12-08", before, removed);

  it("registro inicial: todas com a data da consulta e todas novas", () => {
    expect(build([{ id: id(1), caption: "Antes" }])()).toEqual({
      value: { images: [{ id: id(1), caption: "Antes", date: "2026-12-08" }] },
      newIds: [id(1)],
    });
  });

  it("acompanhamento: anteriores mantêm a data; novas recebem a da consulta", () => {
    expect(
      build(
        [{ id: id(1), caption: "Antes" }, { id: id(2) }, { id: id(3) }],
        previous,
      )(),
    ).toEqual({
      value: {
        images: [...previous.images, { id: id(3), date: "2026-12-08" }],
      },
      newIds: [id(3)],
    });
  });

  it("recusa anterior faltando ou com legenda mudada", () => {
    const message =
      'Resposta da pergunta "Fotos": as fotos de consultas anteriores não podem ser alteradas nem retiradas';
    expect(messageOf(build([{ id: id(2) }], previous))).toBe(message);
    expect(
      messageOf(
        build([{ id: id(1), caption: "Depois" }, { id: id(2) }], previous),
      ),
    ).toBe(message);
  });

  it("anterior removida pelo ADMIN pode faltar; reenviada é recusada", () => {
    const removed = new Set([id(1)]);
    expect(build([{ id: id(2) }], previous, removed)().value.images).toEqual([
      { id: id(2), date: "2026-12-01" },
    ]);
    expect(
      messageOf(
        build(
          [{ id: id(1), caption: "Antes" }, { id: id(2) }],
          previous,
          removed,
        ),
      ),
    ).toBe(
      'Resposta da pergunta "Fotos": foto 1: esta foto foi removida da ficha',
    );
  });
});
