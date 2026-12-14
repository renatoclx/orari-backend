import { describe, expect, it } from "vitest";
import type { TermDoc } from "./term-content-rules";
import {
  fillTermDoc,
  mergeFields,
  mergeKeyOf,
  missingVariables,
  resolveVariables,
  type TermField,
  type TermVariableValues,
} from "./term-fill";

const field = (
  label: string,
  type: "TEXT" | "DATE" = "TEXT",
  required = false,
  key = "k",
): TermField => ({ key, label, type, required });

describe("mergeKeyOf", () => {
  it("tipo + rótulo sem acento, maiúsculas e espaços nas pontas", () => {
    expect(mergeKeyOf({ label: "  Data do RETORNO ", type: "DATE" })).toBe(
      "DATE:data do retorno",
    );
  });
});

describe("mergeFields", () => {
  it("junta rótulos iguais do mesmo tipo; tipo diferente fica separado", () => {
    const merged = mergeFields([
      { fields: [field("Data do retorno", "DATE", false, "a")] },
      {
        fields: [
          field("data do RETORNO", "DATE", true, "b"),
          field("Data do retorno", "TEXT", false, "c"),
        ],
      },
    ]);

    expect(merged).toEqual([
      {
        mergeKey: "DATE:data do retorno",
        label: "Data do retorno",
        type: "DATE",
        required: true,
      },
      {
        mergeKey: "TEXT:data do retorno",
        label: "Data do retorno",
        type: "TEXT",
        required: false,
      },
    ]);
  });

  it("mantém a ordem da primeira aparição", () => {
    const merged = mergeFields([
      { fields: [field("B"), field("A")] },
      { fields: [field("C"), field("b")] },
    ]);
    expect(merged.map((f) => f.label)).toEqual(["B", "A", "C"]);
  });
});

const baseInput = () => ({
  client: {
    name: "Maria",
    document: "12345678909",
    birthDate: new Date("1990-03-15T00:00:00Z"),
    phone: "11987654321",
    email: null as string | null,
    address: null as string | null,
  },
  company: {
    name: "Clínica",
    document: "12345678000190",
    phone: "1133334444",
    address: "Rua A, 10",
    city: "São Paulo",
  },
  professional: { name: "Dra. Ana", registration: "Coren 123" },
  now: new Date("2026-12-10T02:00:00Z"),
  timeZone: "America/Sao_Paulo",
});

describe("resolveVariables", () => {
  it("formata CPF, nascimento, telefone e datas no fuso da empresa", () => {
    const values = resolveVariables(baseInput());

    expect(values["client.document"]).toBe("123.456.789-09");
    expect(values["client.birthDate"]).toBe("15/03/1990");
    expect(values["client.phone"]).toBe("(11) 98765-4321");
    expect(values["company.document"]).toBe("12.345.678/0001-90");
    expect(values["company.phone"]).toBe("(11) 3333-4444");
    expect(values["date.today"]).toBe("09/12/2026");
    expect(values["date.todayLong"]).toBe("9 de dezembro de 2026");
    expect(values["client.email"]).toBeNull();
    expect(values["professional.registration"]).toBe("Coren 123");
  });
});

const doc: TermDoc = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Eu, " },
        {
          type: "placeholder",
          attrs: { source: "variable", key: "client.name" },
        },
        { type: "hardBreak" },
        { type: "placeholder", attrs: { source: "field", key: "ret" } },
        { type: "text", text: " / " },
        { type: "placeholder", attrs: { source: "field", key: "obs" } },
      ],
    },
  ],
};

describe("missingVariables", () => {
  it("aponta a variável usada e sem valor", () => {
    const withEmail: TermDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "placeholder",
              attrs: { source: "variable", key: "client.email" },
            },
            {
              type: "placeholder",
              attrs: { source: "variable", key: "client.name" },
            },
          ],
        },
      ],
    };
    const values = resolveVariables(baseInput());
    expect(missingVariables(withEmail, values)).toEqual(["client.email"]);
    expect(missingVariables(doc, values)).toEqual([]);
  });
});

describe("fillTermDoc", () => {
  it("troca variável, campo DATE e campo opcional vazio", () => {
    const values: TermVariableValues = resolveVariables(baseInput());
    const fields: TermField[] = [
      field("Retorno", "DATE", true, "ret"),
      field("Observação", "TEXT", false, "obs"),
    ];
    const filled = fillTermDoc(
      doc,
      values,
      { [mergeKeyOf(fields[0])]: "2026-12-20" },
      fields,
    );

    expect(filled.content[0]).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "Eu, " },
        { type: "text", text: "Maria" },
        { type: "hardBreak" },
        { type: "text", text: "20/12/2026" },
        { type: "text", text: " / " },
        { type: "text", text: "—" },
      ],
    });
  });
});
