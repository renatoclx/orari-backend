import { Test } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { ClientSignatureService } from "./client-signature.service";

const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64")}`;

describe("ClientSignatureService", () => {
  let service: ClientSignatureService;
  const prismaMock = {
    clientAccount: { findUnique: vi.fn(), update: vi.fn() },
  };
  const cryptoMock = {
    encrypt: vi.fn((v: string) => `enc(${v})`),
    decrypt: vi.fn((v: string) => v.slice(4, -1)),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        ClientSignatureService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AnamnesisCryptoService, useValue: cryptoMock },
      ],
    }).compile();
    service = module.get(ClientSignatureService);
  });

  it("devolve a assinatura guardada da conta, decifrada", async () => {
    prismaMock.clientAccount.findUnique.mockResolvedValue({
      signatureImage: `enc(${PNG})`,
      signatureStyle: "TYPED",
    });
    await expect(service.get("acc-1")).resolves.toEqual({
      image: PNG,
      style: "TYPED",
    });
    expect(prismaMock.clientAccount.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "acc-1" } }),
    );
  });

  it("sem assinatura guardada devolve nulos", async () => {
    prismaMock.clientAccount.findUnique.mockResolvedValue({
      signatureImage: null,
      signatureStyle: null,
    });
    await expect(service.get("acc-1")).resolves.toEqual({
      image: null,
      style: null,
    });
  });

  it("guarda a assinatura cifrada, com a forma", async () => {
    await service.remember("acc-1", PNG, "TYPED");
    expect(prismaMock.clientAccount.update).toHaveBeenCalledWith({
      where: { id: "acc-1" },
      data: { signatureImage: `enc(${PNG})`, signatureStyle: "TYPED" },
    });
  });

  it("sem forma informada guarda como desenhada", async () => {
    await service.remember("acc-1", PNG);
    expect(prismaMock.clientAccount.update).toHaveBeenCalledWith({
      where: { id: "acc-1" },
      data: { signatureImage: `enc(${PNG})`, signatureStyle: "DRAWN" },
    });
  });

  it("apagar limpa imagem e forma", async () => {
    await service.remove("acc-1");
    expect(prismaMock.clientAccount.update).toHaveBeenCalledWith({
      where: { id: "acc-1" },
      data: { signatureImage: null, signatureStyle: null },
    });
  });
});
