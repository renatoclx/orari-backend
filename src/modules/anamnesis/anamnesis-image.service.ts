import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { AuditAction, PeopleType } from "../../../generated/prisma/enums";
import type { Prisma } from "../../../generated/prisma/client";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { detectImageExtension } from "../../common/storage/image-type";
import { PrismaService } from "../../prisma/prisma.service";
import { AuditService } from "../audit/audit.service";
import { PeopleService } from "../people/people.service";
import { AnamnesisAccessService } from "./anamnesis-access.service";
import {
  AnamnesisImageStorage,
  type ImageVariant,
} from "./anamnesis-image-storage.service";

// Limites do servidor: o navegador já reduz a foto (1600 px) e gera a
// miniatura (480 px); estes tetos só barram envio fora do padrão.
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_THUMB_BYTES = 200 * 1024;

type Tx = Prisma.TransactionClient;

export type AttachContext = {
  companyId: string;
  clientId: string;
  userId: string;
  anamnesisId: string;
  entryId: string;
};

/**
 * Fotos das respostas do tipo Imagem. O arquivo é enviado antes de gravar a
 * ficha (fica "pendente"), e só passa a valer quando o registro que o cita é
 * gravado (attach). Pendentes esquecidas são apagadas pelo job de limpeza.
 */
@Injectable()
export class AnamnesisImageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: AnamnesisImageStorage,
    private readonly accessService: AnamnesisAccessService,
    private readonly peopleService: PeopleService,
    private readonly audit: AuditService,
  ) {}

  async upload(
    user: AuthenticatedUser,
    clientId: string,
    image: Buffer,
    thumb: Buffer,
  ): Promise<{ id: string }> {
    await this.accessService.ensureAccess(user);
    // Confere o conteúdo, não a extensão: a foto fica cifrada no disco e
    // ninguém mais a inspeciona depois.
    if (!detectImageExtension(image) || !detectImageExtension(thumb)) {
      throw new BadRequestException("Envie uma foto JPEG ou PNG");
    }
    if (image.length > MAX_IMAGE_BYTES) {
      throw new BadRequestException("A foto aceita até 5 MB");
    }
    if (thumb.length > MAX_THUMB_BYTES) {
      throw new BadRequestException("A miniatura aceita até 200 KB");
    }

    const client = await this.peopleService.findOne(clientId, user.companyId);
    if (client.type !== PeopleType.CLIENT) {
      throw new BadRequestException(
        "clientId deve ser uma pessoa do tipo CLIENT",
      );
    }

    const { id } = await this.prisma.anamnesisImage.create({
      data: {
        companyId: user.companyId,
        clientId,
        uploadedByUserId: user.id,
        size: image.length,
        thumbSize: thumb.length,
      },
      select: { id: true },
    });
    await this.storage.save(id, "full", image);
    await this.storage.save(id, "thumb", thumb);
    return { id };
  }

  async read(
    user: AuthenticatedUser,
    id: string,
    variant: ImageVariant,
  ): Promise<{ bytes: Buffer; contentType: string }> {
    await this.accessService.ensureAccess(user);
    const image = await this.prisma.anamnesisImage.findFirst({
      where: { id, companyId: user.companyId, removedAt: null },
    });
    // Pendente (ainda não gravada na ficha) só aparece para quem a enviou,
    // para a pré-visualização do formulário.
    const visible =
      image && (image.attachedAt || image.uploadedByUserId === user.id);
    const bytes = visible ? await this.storage.read(id, variant) : null;
    if (!bytes) throw new NotFoundException("Foto não encontrada");
    const contentType =
      detectImageExtension(bytes) === "png" ? "image/png" : "image/jpeg";
    return { bytes, contentType };
  }

  async remove(
    user: AuthenticatedUser,
    id: string,
    reason: string,
    ip?: string,
  ): Promise<void> {
    const image = await this.prisma.anamnesisImage.findFirst({
      where: {
        id,
        companyId: user.companyId,
        removedAt: null,
        attachedAt: { not: null },
      },
    });
    if (!image) throw new NotFoundException("Foto não encontrada");

    // A linha fica (com quem removeu e o motivo) para a auditoria; o arquivo
    // sai do disco, que é o objetivo da remoção.
    await this.prisma.$transaction(async (tx) => {
      await tx.anamnesisImage.update({
        where: { id },
        data: {
          removedAt: new Date(),
          removedByUserId: user.id,
          removedReason: reason,
        },
      });
      await this.audit.record(
        {
          companyId: user.companyId,
          userId: user.id,
          action: AuditAction.ANAMNESIS_IMAGE_REMOVED,
          entityType: "ANAMNESIS",
          entityId: image.anamnesisId ?? id,
          clientId: image.clientId,
          ip,
          details: { imageId: id, reason },
        },
        tx,
      );
    });
    await this.storage.remove(id);
  }

  /**
   * Liga as fotos novas ao registro, dentro da transação que grava a ficha.
   * Só aceita foto pendente, do mesmo cliente e enviada por quem grava.
   */
  async attach(tx: Tx, ids: string[], ctx: AttachContext): Promise<void> {
    if (ids.length === 0) return;
    const rows = await tx.anamnesisImage.findMany({
      where: { id: { in: ids } },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    ids.forEach((id, index) => {
      const row = byId.get(id);
      const usable =
        row &&
        row.companyId === ctx.companyId &&
        row.clientId === ctx.clientId &&
        row.uploadedByUserId === ctx.userId &&
        !row.attachedAt &&
        !row.removedAt;
      if (!usable) {
        throw new BadRequestException(
          `foto ${index + 1}: esta foto não pode ser usada nesta ficha`,
        );
      }
    });
    await tx.anamnesisImage.updateMany({
      where: { id: { in: ids } },
      data: {
        anamnesisId: ctx.anamnesisId,
        entryId: ctx.entryId,
        attachedAt: new Date(),
      },
    });
  }

  // Ids removidos entre os informados: a resposta guardada ainda os cita.
  async removedIds(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.anamnesisImage.findMany({
      where: { id: { in: ids }, removedAt: { not: null } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  // Apaga as pendentes mais velhas que o limite (formulário abandonado).
  async purgePending(olderThan: Date): Promise<number> {
    const rows = await this.prisma.anamnesisImage.findMany({
      where: { attachedAt: null, createdAt: { lt: olderThan } },
      select: { id: true },
    });
    if (rows.length === 0) return 0;
    const ids = rows.map((row) => row.id);
    for (const id of ids) await this.storage.remove(id);
    const { count } = await this.prisma.anamnesisImage.deleteMany({
      where: { id: { in: ids }, attachedAt: null },
    });
    return count;
  }
}
