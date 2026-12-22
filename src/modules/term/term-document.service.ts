import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  TermSignatureStyle,
  TermSignMethod,
  TermSignerRole,
  TermStatus,
} from "../../../generated/prisma/enums";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import type { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { AuditService } from "../audit/audit.service";
import { FindTermsQueryDto } from "./dto/find-terms-query.dto";
import { SignInPersonDto, VerifyIdentityDto } from "./dto/sign-in-person.dto";
import type { TermDoc } from "./term-content-rules";
import {
  clientCheckedOf,
  frozenFields,
  readFrozenContent,
} from "./term-frozen-content";
import { TermPdfService } from "./term-pdf.service";
import { actorFromUser, TermSignService } from "./term-sign.service";
import { canCancel, canRevoke } from "./term-status";

const NOT_FOUND = "Documento não encontrado";

export type TermListItem = {
  id: string;
  batchId: string;
  title: string;
  status: TermStatus;
  client: { id: string; name: string };
  professional: { id: string; name: string };
  sentAt: Date;
  signedAt: { professional: Date | null; client: Date | null };
  pdfReady: boolean;
};

export type TermDetail = TermListItem & {
  // A geração do PDF desistiu; a tela oferece "gerar de novo" (POST :id/pdf/retry).
  pdfFailed: boolean;
  subtitle: string | null;
  body: TermDoc;
  checkItems: { key: string; label: string }[];
  fields: { label: string; type: "TEXT" | "DATE"; value: string }[];
  clientChecked: string[] | null;
  signatures: {
    role: TermSignerRole;
    method: TermSignMethod;
    style: TermSignatureStyle;
    signedAt: Date;
    panelUserName: string | null;
  }[];
  cancelReason: string | null;
  revokeReason: string | null;
  // Revogado pelo próprio cliente no app (sem usuário nem motivo).
  revokedByClient: boolean;
  cancelledAt: Date | null;
  revokedAt: Date | null;
  canSignAsProfessional: boolean;
};

// Colunas da listagem. O conteúdo cifrado vem só para ler os nomes congelados no envio.
const listSelect = {
  content: true,
  id: true,
  batchId: true,
  title: true,
  status: true,
  sentAt: true,
  pdfGeneratedAt: true,
  client: { select: { id: true, name: true } },
  professional: { select: { id: true, name: true } },
  signatures: { select: { role: true, signedAt: true } },
} satisfies Prisma.TermDocumentSelect;

const detailSelect = {
  ...listSelect,
  subtitle: true,
  clientId: true,
  professionalId: true,
  content: true,
  cancelReason: true,
  revokeReason: true,
  revokedByClient: true,
  cancelledAt: true,
  revokedAt: true,
  signatures: {
    select: {
      role: true,
      method: true,
      style: true,
      signedAt: true,
      panelUserId: true,
      checkedItems: true,
    },
    orderBy: { signedAt: "asc" },
  },
} satisfies Prisma.TermDocumentSelect;

type ListRow = Prisma.TermDocumentGetPayload<{ select: typeof listSelect }>;

// O que muda no termo ao cancelar ou revogar, e a recusa fora de hora.
const CLOSINGS = {
  cancel: {
    allowed: canCancel,
    refusal: "Este documento não pode mais ser cancelado",
    action: AuditAction.TERM_CANCELLED,
    data: (reason: string, userId: string, at: Date) => ({
      status: TermStatus.CANCELLED,
      cancelReason: reason,
      cancelledAt: at,
      cancelledById: userId,
    }),
  },
  revoke: {
    allowed: canRevoke,
    refusal: "Só um documento assinado pode ser revogado",
    action: AuditAction.TERM_REVOKED,
    data: (reason: string, userId: string, at: Date) => ({
      status: TermStatus.REVOKED,
      revokeReason: reason,
      revokedAt: at,
      revokedById: userId,
    }),
  },
} as const;

/**
 * Termos enviados no painel: listagem, detalhe, as duas assinaturas, o
 * cancelamento e a revogação. Toda consulta é da empresa do usuário logado.
 */
@Injectable()
export class TermDocumentService {
  private readonly logger = new Logger(TermDocumentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoService: AnamnesisCryptoService,
    private readonly auditService: AuditService,
    private readonly signService: TermSignService,
    private readonly pdfService: TermPdfService,
  ) {}

  async findAll(
    { page, limit, clientId, batchId, status, from, to }: FindTermsQueryDto,
    currentUser: AuthenticatedUser,
  ): Promise<PaginatedResult<TermListItem>> {
    const where: Prisma.TermDocumentWhereInput = {
      companyId: currentUser.companyId,
      ...(clientId && { clientId }),
      ...(batchId && { batchId }),
      ...(status && { status }),
      ...((from || to) && { sentAt: { gte: from, lte: to } }),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.termDocument.findMany({
        where,
        select: listSelect,
        // id desempata os termos do mesmo envio (mesmo instante).
        orderBy: [{ sentAt: "desc" }, { id: "asc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.termDocument.count({ where }),
    ]);

    return {
      items: rows.map((row) => this.toListItem(row)),
      total,
      page,
      limit,
    };
  }

  async findOne(
    id: string,
    currentUser: AuthenticatedUser,
  ): Promise<TermDetail> {
    const document = await this.prisma.termDocument.findFirst({
      where: { id, companyId: currentUser.companyId },
      select: detailSelect,
    });
    if (!document) throw new NotFoundException(NOT_FOUND);

    const content = readFrozenContent(this.cryptoService, document.content);

    // Nome de quem estava logado no painel em cada assinatura.
    const panelUserIds = [
      ...new Set(
        document.signatures
          .map((signature) => signature.panelUserId)
          .filter((userId): userId is string => !!userId),
      ),
    ];
    const panelUsers = panelUserIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: panelUserIds }, companyId: currentUser.companyId },
          select: { id: true, name: true },
        })
      : [];
    const nameOf = new Map(panelUsers.map((user) => [user.id, user.name]));

    const account = await this.prisma.user.findUnique({
      where: { id: currentUser.id },
      select: { peopleId: true },
    });
    const professionalSigned = document.signatures.some(
      (signature) => signature.role === "PROFESSIONAL",
    );

    const item = this.toListItem(document);
    const pdfFailed = await this.pdfService.isPdfFailed(document);
    return {
      ...item,
      pdfFailed,
      // Nomes do envio: o documento não muda se o cadastro mudar depois.
      client: { id: document.clientId, name: content.client.name },
      professional: {
        id: document.professionalId,
        name: content.professional.name,
      },
      subtitle: document.subtitle,
      body: content.body,
      checkItems: content.checkItems,
      fields: frozenFields(content),
      clientChecked: clientCheckedOf(document.signatures),
      signatures: document.signatures.map((signature) => ({
        role: signature.role,
        method: signature.method,
        style: signature.style,
        signedAt: signature.signedAt,
        panelUserName: signature.panelUserId
          ? (nameOf.get(signature.panelUserId) ?? null)
          : null,
      })),
      cancelReason: document.cancelReason,
      revokeReason: document.revokeReason,
      revokedByClient: document.revokedByClient,
      cancelledAt: document.cancelledAt,
      revokedAt: document.revokedAt,
      // Mesma regra do serviço de assinatura: só o profissional do termo, enquanto falta a dele.
      canSignAsProfessional:
        !!account?.peopleId &&
        account.peopleId === document.professionalId &&
        !professionalSigned &&
        (document.status === "AWAITING_BOTH" ||
          document.status === "AWAITING_PROFESSIONAL"),
    };
  }

  async signAsProfessional(
    id: string,
    currentUser: AuthenticatedUser,
    ip?: string,
    userAgent?: string,
  ): Promise<TermDetail> {
    await this.prisma.$transaction((tx) =>
      this.signService.signAsProfessional(tx, id, currentUser, ip, userAgent),
    );
    return this.findOne(id, currentUser);
  }

  async signInPerson(
    id: string,
    dto: SignInPersonDto,
    currentUser: AuthenticatedUser,
    ip?: string,
    userAgent?: string,
  ): Promise<TermDetail> {
    await this.signService.signClient(
      id,
      dto,
      actorFromUser(currentUser),
      "IN_PERSON",
      ip,
      userAgent,
    );
    return this.findOne(id, currentUser);
  }

  // Só confere CPF e nascimento; não assina nem muda o termo.
  verifyIdentity(
    id: string,
    dto: VerifyIdentityDto,
    currentUser: AuthenticatedUser,
  ): Promise<{ ok: true }> {
    return this.signService.verifyIdentity(id, dto, actorFromUser(currentUser));
  }

  // A tarefa do PDF desistiu: enfileira de novo e devolve o detalhe atualizado.
  async retryPdf(
    id: string,
    currentUser: AuthenticatedUser,
  ): Promise<TermDetail> {
    await this.pdfService.retry(id, currentUser);
    return this.findOne(id, currentUser);
  }

  cancel(
    id: string,
    reason: string,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<TermDetail> {
    return this.close("cancel", id, reason, currentUser, ip);
  }

  revoke(
    id: string,
    reason: string,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<TermDetail> {
    return this.close("revoke", id, reason, currentUser, ip);
  }

  /**
   * Revogação pelo cliente no app (a posse do termo já foi conferida pela
   * conta). Mesma regra e mesmo update guardado da revogação do painel: se o
   * painel revogar no mesmo instante, só um grava e o outro recebe 409.
   */
  async revokeByClient(
    id: string,
    owner: { companyId: string; clientAccountId: string },
    ip?: string,
  ): Promise<void> {
    const closing = CLOSINGS.revoke;
    await this.prisma.$transaction(async (tx) => {
      const document = await tx.termDocument.findFirst({
        where: { id, companyId: owner.companyId },
        select: { id: true, status: true, clientId: true },
      });
      if (!document) throw new NotFoundException(NOT_FOUND);
      if (!closing.allowed(document.status)) {
        throw new ConflictException(closing.refusal);
      }

      const { count } = await tx.termDocument.updateMany({
        where: { id: document.id, status: document.status },
        data: {
          status: TermStatus.REVOKED,
          revokedAt: new Date(),
          revokedByClient: true,
          revokedById: null,
          revokeReason: null,
        },
      });
      if (count === 0) throw new ConflictException(closing.refusal);

      await this.auditService.record(
        {
          companyId: owner.companyId,
          userId: null,
          clientAccountId: owner.clientAccountId,
          action: closing.action,
          entityType: "TERM",
          entityId: document.id,
          clientId: document.clientId,
          ip,
        },
        tx,
      );
    });
  }

  /**
   * Cancelar ou revogar: confere a situação lida e só grava se ela ainda for a
   * mesma (uma assinatura no meio não é atropelada). Fora de hora, 409 sem mudar nada.
   */
  private async close(
    kind: keyof typeof CLOSINGS,
    id: string,
    reason: string,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<TermDetail> {
    const closing = CLOSINGS[kind];
    await this.prisma.$transaction(async (tx) => {
      const document = await tx.termDocument.findFirst({
        where: { id, companyId: currentUser.companyId },
        select: { id: true, status: true, clientId: true },
      });
      if (!document) throw new NotFoundException(NOT_FOUND);
      if (!closing.allowed(document.status)) {
        throw new ConflictException(closing.refusal);
      }

      const { count } = await tx.termDocument.updateMany({
        where: { id: document.id, status: document.status },
        data: closing.data(reason, currentUser.id, new Date()),
      });
      if (count === 0) throw new ConflictException(closing.refusal);

      await this.auditService.record(
        {
          companyId: currentUser.companyId,
          userId: currentUser.id,
          action: closing.action,
          entityType: "TERM",
          entityId: document.id,
          clientId: document.clientId,
          ip,
        },
        tx,
      );
    });
    return this.findOne(id, currentUser);
  }

  // Nomes do envio (iguais aos do detalhe). Se o conteúdo não abrir, cai para o
  // nome atual do cadastro: uma linha ruim não derruba a página inteira.
  private frozenNames(row: ListRow) {
    try {
      const content = readFrozenContent(this.cryptoService, row.content);
      return {
        client: { id: row.client.id, name: content.client.name },
        professional: {
          id: row.professional.id,
          name: content.professional.name,
        },
      };
    } catch {
      this.logger.warn(
        `Conteúdo do termo ${row.id} não pôde ser lido; usando os nomes atuais do cadastro`,
      );
      return { client: row.client, professional: row.professional };
    }
  }

  private toListItem(row: ListRow): TermListItem {
    const signedAt = (role: TermSignerRole) =>
      row.signatures.find((signature) => signature.role === role)?.signedAt ??
      null;
    return {
      id: row.id,
      batchId: row.batchId,
      title: row.title,
      status: row.status,
      ...this.frozenNames(row),
      sentAt: row.sentAt,
      signedAt: {
        professional: signedAt("PROFESSIONAL"),
        client: signedAt("CLIENT"),
      },
      pdfReady: row.pdfGeneratedAt !== null,
    };
  }
}
