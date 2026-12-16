import "reflect-metadata";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { FindTermsQueryDto } from "./find-terms-query.dto";
import { SaveSignatureDto } from "./save-signature.dto";
import { SignInPersonDto } from "./sign-in-person.dto";
import { TermReasonDto } from "./term-reason.dto";

async function errorsFor<T extends object>(cls: new () => T, payload: object) {
  const errors = await validate(plainToInstance(cls, payload), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  return errors.map((error) => error.property);
}

const signIn = {
  document: "12345678901",
  birthDate: "1990-05-17",
  image: "data:image/png;base64,AAAA",
  checkedItems: ["imagem"],
};

describe("SignInPersonDto", () => {
  it("aceita CPF de 11 dígitos, data aaaa-mm-dd e itens (até nenhum)", async () => {
    await expect(errorsFor(SignInPersonDto, signIn)).resolves.toEqual([]);
    await expect(
      errorsFor(SignInPersonDto, { ...signIn, checkedItems: [] }),
    ).resolves.toEqual([]);
  });

  it("recusa CPF fora de 11 dígitos, data em outro formato e itens que não são texto", async () => {
    await expect(
      errorsFor(SignInPersonDto, {
        ...signIn,
        document: "123.456.789-01",
        birthDate: "17/05/1990",
        checkedItems: [1],
      }),
    ).resolves.toEqual(["checkedItems", "document", "birthDate"]);
    await expect(
      errorsFor(SignInPersonDto, { ...signIn, document: "1234567890" }),
    ).resolves.toEqual(["document"]);
  });

  it("exige imagem e lista de itens", async () => {
    await expect(
      errorsFor(SignInPersonDto, {
        document: signIn.document,
        birthDate: signIn.birthDate,
      }),
    ).resolves.toEqual(["image", "checkedItems"]);
  });
});

describe("TermReasonDto", () => {
  it("aceita de 3 a 500 caracteres, sem contar espaços das pontas", async () => {
    await expect(
      errorsFor(TermReasonDto, { reason: "  Erro  " }),
    ).resolves.toEqual([]);
    await expect(
      errorsFor(TermReasonDto, { reason: "a".repeat(500) }),
    ).resolves.toEqual([]);
    await expect(errorsFor(TermReasonDto, { reason: " ab " })).resolves.toEqual(
      ["reason"],
    );
    await expect(
      errorsFor(TermReasonDto, { reason: "a".repeat(501) }),
    ).resolves.toEqual(["reason"]);
    await expect(errorsFor(TermReasonDto, {})).resolves.toEqual(["reason"]);
  });
});

describe("FindTermsQueryDto", () => {
  it("aceita filtros válidos e converte página e período", async () => {
    const query = plainToInstance(FindTermsQueryDto, {
      clientId: "00000000-0000-4000-8000-000000000001",
      status: "SIGNED",
      from: "2026-12-01T03:00:00.000Z",
      to: "2026-12-31T02:59:59.999Z",
      page: "2",
      limit: "20",
    });
    await expect(validate(query)).resolves.toEqual([]);
    expect(query.from).toBeInstanceOf(Date);
    expect(query.page).toBe(2);
  });

  it("recusa situação desconhecida, cliente fora do formato e data inválida", async () => {
    await expect(
      errorsFor(FindTermsQueryDto, {
        clientId: "abc",
        status: "PENDING",
        from: "ontem",
      }),
    ).resolves.toEqual(["clientId", "status", "from"]);
  });
});

describe("SaveSignatureDto e SignInPersonDto: style", () => {
  const save = { image: "data:image/png;base64,AAAA" };

  it("style é opcional e aceita DRAWN e TYPED", async () => {
    await expect(errorsFor(SaveSignatureDto, save)).resolves.toEqual([]);
    for (const style of ["DRAWN", "TYPED"]) {
      await expect(
        errorsFor(SaveSignatureDto, { ...save, style }),
      ).resolves.toEqual([]);
      await expect(
        errorsFor(SignInPersonDto, { ...signIn, style }),
      ).resolves.toEqual([]);
    }
  });

  it("recusa style fora da lista", async () => {
    await expect(
      errorsFor(SaveSignatureDto, { ...save, style: "SCRIBBLE" }),
    ).resolves.toEqual(["style"]);
    await expect(
      errorsFor(SignInPersonDto, { ...signIn, style: "typed" }),
    ).resolves.toEqual(["style"]);
  });
});
