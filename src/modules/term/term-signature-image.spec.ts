import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { validateSignatureImage } from "./term-signature-image";

const MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = (size: number) =>
  `data:image/png;base64,${Buffer.concat([MAGIC, Buffer.alloc(size - MAGIC.length)]).toString("base64")}`;

describe("validateSignatureImage", () => {
  it("aceita PNG válido de até 200 KB", () => {
    expect(() => validateSignatureImage(png(1000))).not.toThrow();
    expect(() => validateSignatureImage(png(200 * 1024))).not.toThrow();
  });

  it("recusa PNG de 201 KB", () => {
    expect(() => validateSignatureImage(png(201 * 1024))).toThrow(
      new BadRequestException("Assinatura inválida"),
    );
  });

  it("recusa outro tipo de imagem, falso PNG e base64 inválido", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0]);
    expect(() =>
      validateSignatureImage(
        `data:image/jpeg;base64,${jpeg.toString("base64")}`,
      ),
    ).toThrow("Assinatura inválida");
    expect(() =>
      validateSignatureImage(
        `data:image/png;base64,${jpeg.toString("base64")}`,
      ),
    ).toThrow("Assinatura inválida");
    expect(() => validateSignatureImage("data:image/png;base64,@@@")).toThrow(
      "Assinatura inválida",
    );
    expect(() => validateSignatureImage("")).toThrow("Assinatura inválida");
  });
});
