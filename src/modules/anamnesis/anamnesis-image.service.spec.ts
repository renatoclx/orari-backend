import { BadRequestException, NotFoundException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminUser,
  COMPANY_ID,
  regularUser,
} from "../../../test/fixtures/authenticated-users";
import { PrismaService } from "../../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { PeopleService } from "../people/people.service";
import { AnamnesisAccessService } from "./anamnesis-access.service";
import { AnamnesisImageStorage } from "./anamnesis-image-storage.service";
import { AnamnesisImageService } from "./anamnesis-image.service";

const ID = "3f2b8c1e-1d2a-4b5c-9e8f-0a1b2c3d4e5f";
const jpeg = (size = 10) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size)]);

describe("AnamnesisImageService", () => {
  let service: AnamnesisImageService;
  const prismaMock = {
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prismaMock)),
    anamnesisImage: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
  };
  const storageMock = { save: vi.fn(), read: vi.fn(), remove: vi.fn() };
  const accessMock = { ensureAccess: vi.fn() };
  const peopleMock = { findOne: vi.fn() };
  const auditMock = { record: vi.fn() };
  const attachedRow = {
    id: ID,
    companyId: COMPANY_ID,
    clientId: "client-1",
    uploadedByUserId: "outro-usuario",
    anamnesisId: "anamnesis-1",
    attachedAt: new Date(),
    removedAt: null,
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    accessMock.ensureAccess.mockResolvedValue(undefined);
    peopleMock.findOne.mockResolvedValue({ id: "client-1", type: "CLIENT" });
    prismaMock.anamnesisImage.create.mockResolvedValue({ id: ID });
    const moduleRef = await Test.createTestingModule({
      providers: [
        AnamnesisImageService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: AnamnesisImageStorage, useValue: storageMock },
        { provide: AnamnesisAccessService, useValue: accessMock },
        { provide: PeopleService, useValue: peopleMock },
        { provide: AuditService, useValue: auditMock },
      ],
    }).compile();
    service = moduleRef.get(AnamnesisImageService);
  });

  describe("upload", () => {
    it("grava a linha e os dois arquivos", async () => {
      const image = jpeg(100);
      const thumb = jpeg(20);
      await expect(
        service.upload(regularUser, "client-1", image, thumb),
      ).resolves.toEqual({ id: ID });
      expect(prismaMock.anamnesisImage.create).toHaveBeenCalledWith({
        data: {
          companyId: COMPANY_ID,
          clientId: "client-1",
          uploadedByUserId: regularUser.id,
          size: image.length,
          thumbSize: thumb.length,
        },
        select: { id: true },
      });
      expect(storageMock.save).toHaveBeenCalledWith(ID, "full", image);
      expect(storageMock.save).toHaveBeenCalledWith(ID, "thumb", thumb);
    });

    it("recusa o que não é JPEG nem PNG (400), sem gravar", async () => {
      await expect(
        service.upload(regularUser, "client-1", Buffer.from("GIF89a"), jpeg()),
      ).rejects.toThrow("Envie uma foto JPEG ou PNG");
      expect(prismaMock.anamnesisImage.create).not.toHaveBeenCalled();
    });

    it("recusa foto acima de 5 MB e miniatura acima de 200 KB (400)", async () => {
      await expect(
        service.upload(regularUser, "client-1", jpeg(5 * 1024 * 1024), jpeg()),
      ).rejects.toThrow("A foto aceita até 5 MB");
      await expect(
        service.upload(regularUser, "client-1", jpeg(), jpeg(200 * 1024)),
      ).rejects.toThrow("A miniatura aceita até 200 KB");
    });

    it("cliente de outra empresa (404) ou que não é cliente (400)", async () => {
      peopleMock.findOne.mockRejectedValueOnce(new NotFoundException());
      await expect(
        service.upload(regularUser, "x", jpeg(), jpeg()),
      ).rejects.toBeInstanceOf(NotFoundException);
      peopleMock.findOne.mockResolvedValueOnce({ id: "p", type: "EMPLOYEE" });
      await expect(
        service.upload(regularUser, "p", jpeg(), jpeg()),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe("read", () => {
    it("busca só na empresa do usuário e fora das removidas; entrega o conteúdo", async () => {
      prismaMock.anamnesisImage.findFirst.mockResolvedValue(attachedRow);
      storageMock.read.mockResolvedValue(jpeg());
      await expect(service.read(regularUser, ID, "thumb")).resolves.toEqual({
        bytes: jpeg(),
        contentType: "image/jpeg",
      });
      expect(prismaMock.anamnesisImage.findFirst).toHaveBeenCalledWith({
        where: { id: ID, companyId: COMPANY_ID, removedAt: null },
      });
      expect(storageMock.read).toHaveBeenCalledWith(ID, "thumb");
    });

    it("não encontrada, removida ou de outra empresa é 404", async () => {
      prismaMock.anamnesisImage.findFirst.mockResolvedValue(null);
      await expect(service.read(regularUser, ID, "full")).rejects.toThrow(
        "Foto não encontrada",
      );
    });

    it("foto ainda não gravada só aparece para quem a enviou", async () => {
      prismaMock.anamnesisImage.findFirst.mockResolvedValue({
        ...attachedRow,
        attachedAt: null,
      });
      await expect(service.read(regularUser, ID, "full")).rejects.toThrow(
        "Foto não encontrada",
      );
    });

    it("arquivo que sumiu é 404", async () => {
      prismaMock.anamnesisImage.findFirst.mockResolvedValue(attachedRow);
      storageMock.read.mockResolvedValue(null);
      await expect(service.read(regularUser, ID, "full")).rejects.toThrow(
        "Foto não encontrada",
      );
    });
  });

  describe("remove", () => {
    it("marca a remoção, audita com o motivo e apaga os arquivos", async () => {
      prismaMock.anamnesisImage.findFirst.mockResolvedValue(attachedRow);
      await service.remove(adminUser, ID, "Foto de outra cliente", "10.0.0.1");

      expect(prismaMock.anamnesisImage.update).toHaveBeenCalledWith({
        where: { id: ID },
        data: {
          removedAt: expect.any(Date) as Date,
          removedByUserId: adminUser.id,
          removedReason: "Foto de outra cliente",
        },
      });
      expect(auditMock.record).toHaveBeenCalledWith(
        {
          companyId: COMPANY_ID,
          userId: adminUser.id,
          action: "ANAMNESIS_IMAGE_REMOVED",
          entityType: "ANAMNESIS",
          entityId: "anamnesis-1",
          clientId: "client-1",
          ip: "10.0.0.1",
          details: { imageId: ID, reason: "Foto de outra cliente" },
        },
        prismaMock,
      );
      expect(storageMock.remove).toHaveBeenCalledWith(ID);
    });

    it("só remove foto gravada e ainda não removida (404)", async () => {
      prismaMock.anamnesisImage.findFirst.mockResolvedValue(null);
      await expect(service.remove(adminUser, ID, "Motivo")).rejects.toThrow(
        "Foto não encontrada",
      );
      expect(prismaMock.anamnesisImage.findFirst).toHaveBeenCalledWith({
        where: {
          id: ID,
          companyId: COMPANY_ID,
          removedAt: null,
          attachedAt: { not: null },
        },
      });
      expect(storageMock.remove).not.toHaveBeenCalled();
    });
  });

  describe("attach", () => {
    const ctx = {
      companyId: COMPANY_ID,
      clientId: "client-1",
      userId: regularUser.id,
      anamnesisId: "anamnesis-1",
      entryId: "entry-9",
    };
    const pending = {
      ...attachedRow,
      uploadedByUserId: regularUser.id,
      attachedAt: null,
    };

    it("liga as fotos pendentes do autor ao registro", async () => {
      prismaMock.anamnesisImage.findMany.mockResolvedValue([pending]);
      await service.attach(prismaMock as never, [ID], ctx);
      expect(prismaMock.anamnesisImage.updateMany).toHaveBeenCalledWith({
        where: { id: { in: [ID] } },
        data: {
          anamnesisId: "anamnesis-1",
          entryId: "entry-9",
          attachedAt: expect.any(Date) as Date,
        },
      });
    });

    it.each([
      ["de outro cliente", { clientId: "client-2" }],
      ["de outro autor", { uploadedByUserId: "outro" }],
      ["já gravada", { attachedAt: new Date() }],
      ["removida", { removedAt: new Date() }],
      ["de outra empresa", { companyId: "outra" }],
    ])("recusa foto %s (400)", async (_, change) => {
      prismaMock.anamnesisImage.findMany.mockResolvedValue([
        { ...pending, ...change },
      ]);
      await expect(
        service.attach(prismaMock as never, [ID], ctx),
      ).rejects.toThrow("foto 1: esta foto não pode ser usada nesta ficha");
      expect(prismaMock.anamnesisImage.updateMany).not.toHaveBeenCalled();
    });

    it("sem fotos novas não consulta nada", async () => {
      await service.attach(prismaMock as never, [], ctx);
      expect(prismaMock.anamnesisImage.findMany).not.toHaveBeenCalled();
    });
  });

  it("removedIds: as removidas entre os ids informados", async () => {
    prismaMock.anamnesisImage.findMany.mockResolvedValue([{ id: ID }]);
    await expect(service.removedIds([ID, "x"])).resolves.toEqual(new Set([ID]));
    expect(prismaMock.anamnesisImage.findMany).toHaveBeenCalledWith({
      where: { id: { in: [ID, "x"] }, removedAt: { not: null } },
      select: { id: true },
    });
  });

  it("purgePending: apaga arquivos e linhas das pendentes mais velhas que o limite", async () => {
    const limit = new Date("2026-12-08T10:00:00Z");
    prismaMock.anamnesisImage.findMany.mockResolvedValue([{ id: ID }]);
    prismaMock.anamnesisImage.deleteMany.mockResolvedValue({ count: 1 });
    await expect(service.purgePending(limit)).resolves.toBe(1);
    expect(prismaMock.anamnesisImage.findMany).toHaveBeenCalledWith({
      where: { attachedAt: null, createdAt: { lt: limit } },
      select: { id: true },
    });
    expect(storageMock.remove).toHaveBeenCalledWith(ID);
    expect(prismaMock.anamnesisImage.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: [ID] }, attachedAt: null },
    });
  });
});
