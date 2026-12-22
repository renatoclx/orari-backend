import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import { TermStatus } from "../../../generated/prisma/enums";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import type { TermDoc } from "./term-content-rules";
import { clientCheckedOf, readFrozenContent } from "./term-frozen-content";
import { TermSignService } from "./term-sign.service";

const NOT_FOUND = "Documento não encontrado";

// Termos que ainda esperam a assinatura do profissional.
export const PENDING_FOR_PROFESSIONAL: TermStatus[] = [
  TermStatus.AWAITING_BOTH,
  TermStatus.AWAITING_PROFESSIONAL,
];

/** Item da lista dos apps (cliente e profissional). */
export type AppTermItem = {
  id: string;
  title: string;
  status: TermStatus;
  sentAt: Date;
  clientName: string;
  placeName: string;
  pdfReady: boolean;
};

export type AppTermDetail = AppTermItem & {
  subtitle: string | null;
  body: TermDoc;
  checkItems: { key: string; label: string }[];
  clientChecked: string[] | null;
  canSign: boolean;
  cancelled: boolean;
};

// O conteúdo cifrado vem só para ler o nome do cliente e o corpo congelados.
const select = {
  id: true,
  title: true,
  subtitle: true,
  status: true,
  sentAt: true,
  pdfGeneratedAt: true,
  professionalId: true,
  content: true,
  client: { select: { name: true } },
  company: { select: { fantasyName: true, corporateReason: true } },
  revokedAt: true,
  signatures: { select: { role: true, checkedItems: true } },
} satisfies Prisma.TermDocumentSelect;

type Row = Prisma.TermDocumentGetPayload<{ select: typeof select }>;

/**
 * Leitura dos termos para os apps. Toda consulta parte de um filtro de dono
 * (`owner`): o do profissional (empresa + profissional) aqui, e o da conta do
 * cliente na Task do app do cliente. Termo fora do filtro é 404, nunca 403.
 */
@Injectable()
export class TermAppService {
  private readonly logger = new Logger(TermAppService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoService: AnamnesisCryptoService,
    private readonly signService: TermSignService,
  ) {}

  /** Lista pelo filtro completo, do envio mais recente ao mais antigo. */
  async list(where: Prisma.TermDocumentWhereInput): Promise<AppTermItem[]> {
    const rows = await this.prisma.termDocument.findMany({
      where,
      select,
      // id desempata os termos do mesmo envio (mesmo instante).
      orderBy: [{ sentAt: "desc" }, { id: "asc" }],
    });
    return rows.map((row) => this.toItem(row));
  }

  /**
   * Detalhe pelo filtro de dono. `signerProfessionalId` é o profissional que
   * está olhando (null no app do cliente): só ele vê `canSign`.
   */
  async findOne(
    id: string,
    owner: Prisma.TermDocumentWhereInput,
    signerProfessionalId: string | null,
  ): Promise<AppTermDetail> {
    // revokedAt só interessa ao app do cliente: a resposta do profissional não muda.
    const full = await this.findOneFull(id, owner, signerProfessionalId);
    delete (full as Partial<typeof full>).revokedAt;
    return full;
  }

  /** Como `findOne`, mais a data da revogação (usada pelo app do cliente). */
  async findOneFull(
    id: string,
    owner: Prisma.TermDocumentWhereInput,
    signerProfessionalId: string | null,
  ): Promise<AppTermDetail & { revokedAt: Date | null }> {
    const row = await this.prisma.termDocument.findFirst({
      where: { ...owner, id },
      select,
    });
    if (!row) throw new NotFoundException(NOT_FOUND);

    const content = readFrozenContent(this.cryptoService, row.content);
    const professionalSigned = row.signatures.some(
      (signature) => signature.role === "PROFESSIONAL",
    );
    return {
      ...this.toItem(row),
      subtitle: row.subtitle,
      body: content.body,
      checkItems: content.checkItems,
      clientChecked: clientCheckedOf(row.signatures),
      // Mesma regra do painel: só o profissional do termo, enquanto falta a dele.
      canSign:
        signerProfessionalId !== null &&
        signerProfessionalId === row.professionalId &&
        !professionalSigned &&
        PENDING_FOR_PROFESSIONAL.includes(row.status),
      cancelled: row.status === TermStatus.CANCELLED,
      revokedAt: row.revokedAt,
    };
  }

  // Filtro de dono do app do profissional: só os termos dele, na empresa dele.
  private ownerOfProfessional(
    user: AuthenticatedUser,
    professionalId: string,
  ): Prisma.TermDocumentWhereInput {
    return { companyId: user.companyId, professionalId };
  }

  findPendingOfProfessional(user: AuthenticatedUser, professionalId: string) {
    return this.list({
      ...this.ownerOfProfessional(user, professionalId),
      status: { in: PENDING_FOR_PROFESSIONAL },
    }).then((items) => ({ items }));
  }

  findOneOfProfessional(
    id: string,
    user: AuthenticatedUser,
    professionalId: string,
  ) {
    return this.findOne(
      id,
      this.ownerOfProfessional(user, professionalId),
      professionalId,
    );
  }

  /** Assinatura do profissional pelo app (grava o método APP). */
  async signAsProfessional(
    id: string,
    user: AuthenticatedUser,
    professionalId: string,
    ip?: string,
    userAgent?: string,
  ): Promise<AppTermDetail> {
    const owner = this.ownerOfProfessional(user, professionalId);
    // Termo de outro profissional: 404 (o serviço de assinatura diria 403 e revelaria que existe).
    const owned = await this.prisma.termDocument.findFirst({
      where: { ...owner, id },
      select: { id: true },
    });
    if (!owned) throw new NotFoundException(NOT_FOUND);

    await this.prisma.$transaction((tx) =>
      this.signService.signAsProfessional(tx, id, user, ip, userAgent, "APP"),
    );
    return this.findOne(id, owner, professionalId);
  }

  // Nome do cliente congelado no envio; se o conteúdo não abrir, cai para o
  // cadastro atual: uma linha ruim não derruba a lista inteira.
  private clientNameOf(row: Row): string {
    try {
      return readFrozenContent(this.cryptoService, row.content).client.name;
    } catch {
      this.logger.warn(`Conteúdo do termo ${row.id} não pôde ser lido`);
      return row.client.name;
    }
  }

  private toItem(row: Row): AppTermItem {
    return {
      id: row.id,
      title: row.title,
      status: row.status,
      sentAt: row.sentAt,
      clientName: this.clientNameOf(row),
      placeName: row.company.fantasyName ?? row.company.corporateReason,
      pdfReady: row.pdfGeneratedAt !== null,
    };
  }
}
