// @Type (class-transformer) depende do reflect-metadata, que em runtime é carregado pelo Nest.
import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { CreateTermTemplateDto } from "./create-term-template.dto";

const field = { key: "cidade", label: "Cidade", type: "TEXT", required: true };
const base = {
  name: "Termo",
  title: "Título",
  body: { type: "doc" },
  fields: [field],
  checkItems: [{ key: "aceite", label: "Li e concordo" }],
};

async function errorsFor(payload: object) {
  const errors = await validate(
    plainToInstance(CreateTermTemplateDto, payload),
    { whitelist: true, forbidNonWhitelisted: true },
  );
  return errors.map((error) => error.property);
}

describe("CreateTermTemplateDto", () => {
  it("aceita modelo válido, com campos opcionais", async () => {
    await expect(
      errorsFor({ ...base, description: "Uso de imagem", subtitle: "Sub" }),
    ).resolves.toEqual([]);
  });

  it("aceita modelo sem campos nem itens de marcar", async () => {
    await expect(
      errorsFor({ ...base, fields: [], checkItems: [] }),
    ).resolves.toEqual([]);
  });

  it("recusa chave de campo fora do padrão", async () => {
    await expect(
      errorsFor({ ...base, fields: [{ ...field, key: "Campo 1" }] }),
    ).resolves.toEqual(["fields"]);
  });

  it("recusa tipo de campo desconhecido", async () => {
    await expect(
      errorsFor({ ...base, fields: [{ ...field, type: "NUMBER" }] }),
    ).resolves.toEqual(["fields"]);
  });

  it("recusa mais de 30 campos", async () => {
    const fields = Array.from({ length: 31 }, (_, i) => ({
      ...field,
      key: `campo-${i}`,
      label: `Campo ${i}`,
    }));
    await expect(errorsFor({ ...base, fields })).resolves.toEqual(["fields"]);
  });

  it("recusa mais de 20 itens de marcar e chave inválida", async () => {
    const checkItems = Array.from({ length: 21 }, (_, i) => ({
      key: `item-${i}`,
      label: "Texto",
    }));
    await expect(errorsFor({ ...base, checkItems })).resolves.toEqual([
      "checkItems",
    ]);
    await expect(
      errorsFor({ ...base, checkItems: [{ key: "A B", label: "x" }] }),
    ).resolves.toEqual(["checkItems"]);
  });
});
