import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminUser } from "../../../test/fixtures/authenticated-users";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { MySignatureService } from "./my-signature.service";

const PNG = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64")}`;

describe("MySignatureService", () => {
  let service: MySignatureService;
  const prismaMock = {
    user: { findUnique: vi.fn() },
    people: { findUnique: vi.fn(), update: vi.fn() },
  };
  const cryptoMock = {
    encrypt: vi.fn((v: string) => `enc(${v})`),
    decrypt: vi.fn((v: string) => v.slice(4, -1)),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    prismaMock.user.findUnique.mockResolvedValue({
      peopleId: "prof-1",
      people: { type: "PROFESSIONAL" },
    });
    const module = await Test.createTestingModule({
      providers: [
        MySignatureService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AnamnesisCryptoService, useValue: cryptoMock },
      ],
    }).compile();
    service = module.get(MySignatureService);
  });

  it("devolve a assinatura salva, decifrada", async () => {
    prismaMock.people.findUnique.mockResolvedValue({
      signatureImage: `enc(${PNG})`,
      signatureStyle: "TYPED",
    });
    await expect(service.get(adminUser)).resolves.toEqual({
      image: PNG,
      style: "TYPED",
    });
  });

  it("sem assinatura salva devolve null", async () => {
    prismaMock.people.findUnique.mockResolvedValue({
      signatureImage: null,
      signatureStyle: null,
    });
    await expect(service.get(adminUser)).resolves.toEqual({
      image: null,
      style: null,
    });
  });

  it("grava a assinatura cifrada junto com a forma (padrão DRAWN)", async () => {
    await service.save(adminUser, PNG);
    expect(prismaMock.people.update).toHaveBeenCalledWith({
      where: { id: "prof-1" },
      data: { signatureImage: `enc(${PNG})`, signatureStyle: "DRAWN" },
    });
  });

  it("grava a forma digitada quando informada", async () => {
    await service.save(adminUser, PNG, "TYPED");
    expect(prismaMock.people.update).toHaveBeenCalledWith({
      where: { id: "prof-1" },
      data: { signatureImage: `enc(${PNG})`, signatureStyle: "TYPED" },
    });
  });

  it("recusa imagem inválida (400) sem gravar", async () => {
    await expect(
      service.save(adminUser, "data:image/png;base64,AAAA"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prismaMock.people.update).not.toHaveBeenCalled();
  });

  it("usuário sem vínculo com profissional: 403", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      peopleId: null,
      people: null,
    });
    const error = new ForbiddenException(
      "Só quem é profissional tem assinatura",
    );
    await expect(service.get(adminUser)).rejects.toThrow(error);
    await expect(service.save(adminUser, PNG)).rejects.toThrow(error);
  });

  it("vínculo com pessoa que não é profissional: 403", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      peopleId: "client-1",
      people: { type: "CLIENT" },
    });
    const error = new ForbiddenException(
      "Só quem é profissional tem assinatura",
    );
    await expect(service.get(adminUser)).rejects.toThrow(error);
    await expect(service.save(adminUser, PNG)).rejects.toThrow(error);
    expect(prismaMock.people.update).not.toHaveBeenCalled();
  });
});
