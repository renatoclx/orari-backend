import { ConflictException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
  afterSignature,
  canCancel,
  canRevoke,
  TERM_STATUS_LABELS,
} from "./term-status";

describe("afterSignature", () => {
  it("primeira assinatura: vira aguardando a outra parte", () => {
    expect(afterSignature("AWAITING_BOTH", "PROFESSIONAL")).toBe(
      "AWAITING_CLIENT",
    );
    expect(afterSignature("AWAITING_BOTH", "CLIENT")).toBe(
      "AWAITING_PROFESSIONAL",
    );
  });

  it("segunda assinatura: assinado", () => {
    expect(afterSignature("AWAITING_PROFESSIONAL", "PROFESSIONAL")).toBe(
      "SIGNED",
    );
    expect(afterSignature("AWAITING_CLIENT", "CLIENT")).toBe("SIGNED");
  });

  it.each([
    ["AWAITING_PROFESSIONAL", "CLIENT"],
    ["AWAITING_CLIENT", "PROFESSIONAL"],
    ["SIGNED", "CLIENT"],
    ["SIGNED", "PROFESSIONAL"],
    ["REVOKED", "CLIENT"],
    ["CANCELLED", "PROFESSIONAL"],
  ] as const)("%s + %s: 409", (status, role) => {
    expect(() => afterSignature(status, role)).toThrow(ConflictException);
    expect(() => afterSignature(status, role)).toThrow(
      "Este documento não aceita mais esta assinatura",
    );
  });
});

describe("canCancel / canRevoke", () => {
  it("cancela só nos três aguardando", () => {
    expect(canCancel("AWAITING_BOTH")).toBe(true);
    expect(canCancel("AWAITING_PROFESSIONAL")).toBe(true);
    expect(canCancel("AWAITING_CLIENT")).toBe(true);
    expect(canCancel("SIGNED")).toBe(false);
    expect(canCancel("REVOKED")).toBe(false);
    expect(canCancel("CANCELLED")).toBe(false);
  });

  it("revoga só o assinado", () => {
    expect(canRevoke("SIGNED")).toBe(true);
    expect(canRevoke("AWAITING_BOTH")).toBe(false);
    expect(canRevoke("REVOKED")).toBe(false);
    expect(canRevoke("CANCELLED")).toBe(false);
  });
});

it("textos das situações", () => {
  expect(TERM_STATUS_LABELS).toEqual({
    AWAITING_BOTH: "Aguardando assinaturas",
    AWAITING_PROFESSIONAL: "Aguardando assinatura do profissional",
    AWAITING_CLIENT: "Aguardando assinatura do cliente",
    SIGNED: "Assinado",
    REVOKED: "Revogado",
    CANCELLED: "Cancelado",
  });
});
