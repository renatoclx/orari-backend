import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import { PeopleType, TermStatus } from "../../../generated/prisma/enums";
import { PrismaService } from "../../prisma/prisma.service";
import { CompanyAccessService } from "../company-access/company-access.service";
import { ClientSignatureService } from "./client-signature.service";
import { SignInPersonDto, VerifyIdentityDto } from "./dto/sign-in-person.dto";
import {
  TermAppService,
  type AppTermDetail,
  type AppTermItem,
} from "./term-app.service";
import { TermDocumentService } from "./term-document.service";
import { TermPdfService } from "./term-pdf.service";
import { TermSignService, type TermActor } from "./term-sign.service";
import { canRevoke } from "./term-status";

const NOT_FOUND = "Documento não encontrado";

// O cliente ainda precisa assinar.
const TO_SIGN: TermStatus[] = [
  TermStatus.AWAITING_BOTH,
  TermStatus.AWAITING_CLIENT,
];
// Já assinados por ele (falta o profissional, assinado ou revogado). Cancelado nunca aparece.
const SIGNED: TermStatus[] = [
  TermStatus.AWAITING_PROFESSIONAL,
  TermStatus.SIGNED,
  TermStatus.REVOKED,
];

export type ClientTermDetail = AppTermDetail & {
  canRevoke: boolean;
  revokedAt: Date | null;
};

/**
 * Termos no app do cliente. Toda consulta parte da conta: só os cadastros dela
 * (People com `clientAccountId`) em locais com a funcionalidade `terms`. Termo
 * fora disso é 404, nunca 403.
 */
@Injectable()
export class TermClientAppService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly companyAccess: CompanyAccessService,
    private readonly appService: TermAppService,
    private readonly signService: TermSignService,
    private readonly documentService: TermDocumentService,
    private readonly pdfService: TermPdfService,
    private readonly signatureService: ClientSignatureService,
  ) {}

  private readonly logger = new Logger(TermClientAppService.name);

  async list(
    accountId: string,
  ): Promise<{ toSign: AppTermItem[]; signed: AppTermItem[] }> {
    const owner = await this.ownerOf(accountId);
    const [toSign, signed] = await Promise.all([
      this.appService.list({ ...owner, status: { in: TO_SIGN } }),
      this.appService.list({ ...owner, status: { in: SIGNED } }),
    ]);
    return { toSign, signed };
  }

  // Número do selo no app: quantos termos esperam a assinatura do cliente.
  async pendingCount(accountId: string): Promise<number> {
    const owner = await this.ownerOf(accountId);
    return this.prisma.termDocument.count({
      where: { ...owner, status: { in: TO_SIGN } },
    });
  }

  async findOne(accountId: string, id: string): Promise<ClientTermDetail> {
    const owner = await this.ownerOf(accountId);
    const { revokedAt, ...detail } = await this.appService.findOneFull(
      id,
      owner,
      null,
    );
    // Sem profissional olhando o canSign do serviço vem falso; para o cliente
    // vale enquanto a assinatura dele ainda falta.
    return {
      ...detail,
      canSign: TO_SIGN.includes(detail.status),
      canRevoke: canRevoke(detail.status),
      revokedAt,
    };
  }

  async verifyIdentity(
    accountId: string,
    id: string,
    dto: VerifyIdentityDto,
  ): Promise<{ ok: true }> {
    const { actor } = await this.owned(accountId, id);
    return this.signService.verifyIdentity(id, dto, actor);
  }

  async sign(
    accountId: string,
    id: string,
    dto: SignInPersonDto,
    ip?: string,
    userAgent?: string,
  ): Promise<ClientTermDetail> {
    const { actor } = await this.owned(accountId, id);
    await this.signService.signClient(id, dto, actor, "APP", ip, userAgent);
    // Guarda a assinatura usada para o "Usar a mesma assinatura" dos próximos
    // termos. O termo já está assinado: falhar aqui não pode desfazê-lo.
    try {
      await this.signatureService.remember(accountId, dto.image, dto.style);
    } catch (error) {
      this.logger.error(
        `Não foi possível guardar a assinatura da conta ${accountId}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
    return this.findOne(accountId, id);
  }

  async revoke(
    accountId: string,
    id: string,
    ip?: string,
  ): Promise<ClientTermDetail> {
    const { owner } = await this.owned(accountId, id);
    await this.documentService.revokeByClient(id, owner, ip);
    return this.findOne(accountId, id);
  }

  async pdf(accountId: string, id: string, ip?: string): Promise<Buffer> {
    const { owner } = await this.owned(accountId, id);
    return this.pdfService.downloadForAccount(id, owner, ip);
  }

  async revocationPdf(
    accountId: string,
    id: string,
    ip?: string,
  ): Promise<Buffer> {
    const { owner } = await this.owned(accountId, id);
    return this.pdfService.downloadRevocationForAccount(id, owner, ip);
  }

  // Cadastros da conta nos locais com `terms`: o filtro de dono de toda leitura.
  private async ownerOf(
    accountId: string,
  ): Promise<Prisma.TermDocumentWhereInput> {
    const people = await this.prisma.people.findMany({
      where: {
        clientAccountId: accountId,
        type: PeopleType.CLIENT,
        deletedAt: null,
      },
      select: { id: true, companyId: true },
    });
    const allowed = await Promise.all(
      people.map((person) =>
        this.companyAccess.can(person.companyId, "terms", "view"),
      ),
    );
    return {
      clientId: { in: people.filter((_, i) => allowed[i]).map((p) => p.id) },
    };
  }

  // Confere a posse antes de qualquer ação e monta o ator com a empresa do
  // documento (a conta pode ter cadastro em vários locais).
  private async owned(accountId: string, id: string) {
    const document = await this.prisma.termDocument.findFirst({
      where: { ...(await this.ownerOf(accountId)), id },
      select: { id: true, companyId: true, clientId: true },
    });
    if (!document) throw new NotFoundException(NOT_FOUND);
    const owner = { companyId: document.companyId, clientAccountId: accountId };
    const actor: TermActor = { ...owner, userId: null };
    return { owner, actor };
  }
}
