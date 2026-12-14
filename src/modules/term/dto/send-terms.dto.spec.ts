import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { MergedFieldsQueryDto } from "./merged-fields-query.dto";
import { SendTermsDto } from "./send-terms.dto";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const base = {
  clientId: id(1),
  professionalId: id(2),
  templateIds: [id(3)],
  fieldValues: { "TEXT:cidade": "Recife" },
};

async function errorsFor<T extends object>(cls: new () => T, payload: object) {
  const errors = await validate(plainToInstance(cls, payload), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
}

describe("SendTermsDto", () => {
  it("aceita envio válido, com ou sem signNow", async () => {
    await expect(errorsFor(SendTermsDto, base)).resolves.toEqual([]);
    await expect(
      errorsFor(SendTermsDto, { ...base, signNow: true }),
    ).resolves.toEqual([]);
  });

  it("recusa 0 ou mais de 10 modelos e modelos repetidos", async () => {
    await expect(
      errorsFor(SendTermsDto, { ...base, templateIds: [] }),
    ).resolves.toEqual(["templateIds"]);
    const many = Array.from(
      { length: 11 },
      (_, i) => `00000000-0000-4000-8000-0000000000${10 + i}`,
    );
    await expect(
      errorsFor(SendTermsDto, { ...base, templateIds: many }),
    ).resolves.toEqual(["templateIds"]);
    await expect(
      errorsFor(SendTermsDto, { ...base, templateIds: [id(3), id(3)] }),
    ).resolves.toEqual(["templateIds"]);
  });

  it("recusa valor com mais de 200 caracteres ou que não é texto", async () => {
    await expect(
      errorsFor(SendTermsDto, { ...base, fieldValues: { a: "x".repeat(201) } }),
    ).resolves.toEqual(["fieldValues"]);
    await expect(
      errorsFor(SendTermsDto, { ...base, fieldValues: { a: 1 } }),
    ).resolves.toEqual(["fieldValues"]);
  });

  it("recusa ids que não são uuid", async () => {
    await expect(
      errorsFor(SendTermsDto, { ...base, clientId: "x" }),
    ).resolves.toEqual(["clientId"]);
  });
});

describe("MergedFieldsQueryDto", () => {
  it("separa os ids por vírgula", () => {
    const dto = plainToInstance(MergedFieldsQueryDto, {
      ids: `${id(1)},${id(2)}`,
    });
    expect(dto.ids).toEqual([id(1), id(2)]);
  });

  it("recusa id inválido", async () => {
    await expect(
      errorsFor(MergedFieldsQueryDto, { ids: `${id(1)},x` }),
    ).resolves.toEqual(["ids"]);
  });
});
