import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from "@nestjs/common";
import { createHash } from "node:crypto";
// O pdfmake exporta uma instância (module.exports); só o `import =` a mantém inteira.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import pdfmake = require("pdfmake");
import { Prisma } from "../../../generated/prisma/client";
import { AuditAction, TermStatus } from "../../../generated/prisma/enums";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import type { JobQueue } from "../../common/jobs/job-queue";
import { JobRunner } from "../../common/jobs/job-runner";
import { companyLogoDataUrl } from "../../common/pdf/company-logo";
import { configurePdfFonts } from "../../common/pdf/pdf-fonts";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { LocalFileStorage } from "../../common/storage/local-file-storage.service";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { formatAddress, formatPhone } from "../anamnesis/anamnesis-pdf-format";
import { AuditService } from "../audit/audit.service";
import { readFrozenContent } from "./term-frozen-content";
import { TermFileStorage } from "./term-file-storage";
import { buildTermPdf } from "./term-pdf-document";
import { buildTermRevocationPdf } from "./term-revocation-pdf-document";

export const GENERATE_PDF_JOB = "term.generate-pdf";
const NOT_READY =
  "O documento ainda está sendo gerado. Tente de novo em instantes";
const NOT_SIGNED = "Este documento ainda não foi assinado";
const NOT_REVOKED = "Este documento não foi revogado";
const NO_RETRY = "O documento não precisa ser gerado de novo";

// Só termo assinado (ou assinado e depois revogado) tem PDF.
const hasPdf = (status: TermStatus) =>
  status === TermStatus.SIGNED || status === TermStatus.REVOKED;

/** Termo como a decisão "o PDF falhou?" precisa ver. */
export type PdfCheck = {
  id: string;
  status: TermStatus;
  pdfGeneratedAt: Date | null;
};

// Tudo que o PDF precisa do termo; o texto sai do conteúdo congelado.
const pdfSelect = {
  id: true,
  title: true,
  subtitle: true,
  sentAt: true,
  pdfGeneratedAt: true,
  content: true,
  templateVersion: {
    select: { version: true, template: { select: { name: true } } },
  },
  company: {
    select: {
      corporateReason: true,
      fantasyName: true,
      timezone: true,
      logoUrl: true,
      contacts: {
        where: { isPrincipal: true, deletedAt: null },
        select: { phone: true },
        take: 1,
      },
      addresses: {
        where: { isPrincipal: true, deletedAt: null },
        select: {
          cep: true,
          street: true,
          number: true,
          complement: true,
          neighborhood: true,
          city: {
            select: { name: true, state: { select: { acronym: true } } },
          },
        },
        take: 1,
      },
    },
  },
  signatures: { orderBy: { signedAt: "asc" } },
} satisfies Prisma.TermDocumentSelect;

/**
 * PDF do termo assinado: gerado uma vez, por tarefa em segundo plano, quando as
 * duas assinaturas existem; o arquivo (cifrado) e o SHA-256 nunca mudam.
 */
@Injectable()
export class TermPdfService implements OnModuleInit {
  private readonly logger = new Logger(TermPdfService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoService: AnamnesisCryptoService,
    private readonly auditService: AuditService,
    private readonly files: TermFileStorage,
    private readonly jobRunner: JobRunner,
    private readonly logoStorage: LocalFileStorage,
    @Inject(JOB_QUEUE) private readonly jobQueue: JobQueue,
  ) {
    configurePdfFonts();
  }

  onModuleInit(): void {
    this.jobRunner.register({
      type: GENERATE_PDF_JOB,
      handle: (payload) => this.generate(String(payload.documentId)),
    });
  }

  /**
   * Tratador da tarefa. Idempotente (a tarefa pode rodar duas vezes): termo que
   * já tem PDF não é tocado. Qualquer erro sobe, nada é registrado e a fila
   * tenta de novo.
   */
  async generate(documentId: string): Promise<void> {
    const document = await this.prisma.termDocument.findFirst({
      where: { id: documentId },
      select: pdfSelect,
    });
    if (!document || document.pdfGeneratedAt) return;
    // Sem as duas assinaturas não há o que gerar (não deveria ter sido enfileirado).
    if (document.signatures.length < 2) return;

    const content = readFrozenContent(this.cryptoService, document.content);
    const { company } = document;
    const [address] = company.addresses;
    const [contact] = company.contacts;
    const checked = new Set(
      document.signatures.flatMap(
        (signature) => (signature.checkedItems as string[] | null) ?? [],
      ),
    );

    const panelUserIds = [
      ...new Set(
        document.signatures
          .map((signature) => signature.panelUserId)
          .filter((id): id is string => !!id),
      ),
    ];
    const panelUsers = panelUserIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: panelUserIds } },
          select: { id: true, name: true },
        })
      : [];
    const nameOf = new Map(panelUsers.map((user) => [user.id, user.name]));

    const definition = buildTermPdf({
      company: {
        name: company.fantasyName ?? company.corporateReason,
        logo: await companyLogoDataUrl(company.logoUrl, this.logoStorage),
        address: address ? formatAddress(address) : null,
        phone: contact?.phone ? formatPhone(contact.phone) : null,
        city: address?.city.name ?? null,
      },
      title: document.title,
      subtitle: document.subtitle,
      body: content.body,
      checkItems: content.checkItems.map((item) => ({
        label: item.label,
        checked: checked.has(item.key),
      })),
      client: {
        name: content.client.name,
        document: content.client.document,
      },
      professional: content.professional,
      signatures: document.signatures.map((signature) => ({
        role: signature.role,
        image: this.cryptoService.decrypt(signature.image),
        signedAt: signature.signedAt,
        method: signature.method,
        style: signature.style,
        ip: signature.ip,
        userAgent: signature.userAgent,
        panelUserName: signature.panelUserId
          ? (nameOf.get(signature.panelUserId) ?? null)
          : null,
      })),
      documentId: document.id,
      templateName: document.templateVersion.template.name,
      templateVersion: document.templateVersion.version,
      sentAt: document.sentAt,
      timeZone: company.timezone,
    });

    const pdf = await pdfmake.createPdf(definition).getBuffer();
    // Grava num temporário único e só renomeia quem ganhar o registro: duas
    // gerações simultâneas geram bytes diferentes (data de criação do pdfmake)
    // e o hash no banco tem de bater com o arquivo final.
    const temp = await this.files.saveTemp(document.id, pdf);
    try {
      // O registro e o rename ficam na mesma transação: se o rename falhar, o
      // registro desfaz e a tarefa tenta de novo (nunca "gerado" sem arquivo).
      // Uma execução concorrente espera o lock da linha, vê count 0 e desiste.
      const won = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.termDocument.updateMany({
          where: { id: document.id, pdfGeneratedAt: null },
          data: {
            pdfSha256: createHash("sha256").update(pdf).digest("hex"),
            pdfGeneratedAt: new Date(),
          },
        });
        if (count === 1) await this.files.commit(document.id, temp);
        return count === 1;
      });
      if (!won) await this.files.discard(temp);
    } catch (error) {
      await this.files.discard(temp);
      throw error;
    }
  }

  /** Bytes do PDF pronto; antes disso (ou com o arquivo ausente), 409. */
  download(
    id: string,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<Buffer> {
    return this.deliver(id, currentUser.companyId, ip, {
      userId: currentUser.id,
    });
  }

  /** Mesmo PDF para o cliente no app (posse já conferida); audita com a conta. */
  downloadForAccount(
    id: string,
    owner: { companyId: string; clientAccountId: string },
    ip?: string,
  ): Promise<Buffer> {
    return this.deliver(id, owner.companyId, ip, {
      userId: null,
      clientAccountId: owner.clientAccountId,
    });
  }

  // Leitura e 409 iguais para o painel e para o app; só quem audita muda.
  private async deliver(
    id: string,
    companyId: string,
    ip: string | undefined,
    actor: { userId: string | null; clientAccountId?: string },
  ): Promise<Buffer> {
    const document = await this.prisma.termDocument.findFirst({
      where: { id, companyId },
      select: { id: true, clientId: true, status: true, pdfGeneratedAt: true },
    });
    if (!document) throw new NotFoundException("Documento não encontrado");
    // "Sendo gerado" só faz sentido para quem já foi assinado.
    if (!hasPdf(document.status)) throw new ConflictException(NOT_SIGNED);
    if (!document.pdfGeneratedAt) throw new ConflictException(NOT_READY);

    const pdf = await this.files.read(document.id);
    if (!pdf) {
      // Registrado como gerado sem arquivo legível: não se resolve sozinho,
      // alguém precisa olhar (disco, backup ou chave).
      this.logger.error(
        `PDF do termo ${document.id} registrado como gerado, mas o arquivo não foi lido`,
      );
      throw new ConflictException(NOT_READY);
    }

    await this.auditService.record({
      companyId,
      ...actor,
      action: AuditAction.TERM_PDF_DOWNLOADED,
      entityType: "TERM",
      entityId: document.id,
      clientId: document.clientId,
      ip,
    });
    return pdf;
  }

  /** Comprovante de revogação (gerado na hora); só de termo revogado, senão 409. */
  downloadRevocation(
    id: string,
    currentUser: AuthenticatedUser,
    ip?: string,
  ): Promise<Buffer> {
    return this.deliverRevocation(id, currentUser.companyId, ip, {
      userId: currentUser.id,
    });
  }

  /** Mesmo comprovante para o cliente no app (posse já conferida). */
  downloadRevocationForAccount(
    id: string,
    owner: { companyId: string; clientAccountId: string },
    ip?: string,
  ): Promise<Buffer> {
    return this.deliverRevocation(id, owner.companyId, ip, {
      userId: null,
      clientAccountId: owner.clientAccountId,
    });
  }

  // Os dados da revogação não mudam depois de gravados: não há arquivo nem tarefa,
  // o PDF é montado a cada download.
  private async deliverRevocation(
    id: string,
    companyId: string,
    ip: string | undefined,
    actor: { userId: string | null; clientAccountId?: string },
  ): Promise<Buffer> {
    const document = await this.prisma.termDocument.findFirst({
      where: { id, companyId },
      select: {
        id: true,
        clientId: true,
        status: true,
        title: true,
        content: true,
        pdfSha256: true,
        revokedAt: true,
        revokedByClient: true,
        revokeReason: true,
        revokedBy: { select: { name: true } },
        signatures: { select: { signedAt: true } },
        company: {
          select: {
            corporateReason: true,
            fantasyName: true,
            timezone: true,
            logoUrl: true,
            contacts: {
              where: { isPrincipal: true, deletedAt: null },
              select: { phone: true },
              take: 1,
            },
            addresses: {
              where: { isPrincipal: true, deletedAt: null },
              select: {
                cep: true,
                street: true,
                number: true,
                complement: true,
                neighborhood: true,
                city: {
                  select: { name: true, state: { select: { acronym: true } } },
                },
              },
              take: 1,
            },
          },
        },
      },
    });
    if (!document) throw new NotFoundException("Documento não encontrado");
    if (document.status !== TermStatus.REVOKED || !document.revokedAt) {
      throw new ConflictException(NOT_REVOKED);
    }
    // O código do arquivo assinado ainda não existe (revogado antes de o PDF
    // ficar pronto): o comprovante não teria o que identificar.
    if (!document.pdfSha256) throw new ConflictException(NOT_READY);

    const content = readFrozenContent(this.cryptoService, document.content);
    const { company } = document;
    const [address] = company.addresses;
    const [contact] = company.contacts;
    const signedAt = document.signatures.reduce<Date>(
      (last, s) => (s.signedAt > last ? s.signedAt : last),
      document.signatures[0]?.signedAt ?? document.revokedAt,
    );

    const definition = buildTermRevocationPdf({
      company: {
        name: company.fantasyName ?? company.corporateReason,
        logo: await companyLogoDataUrl(company.logoUrl, this.logoStorage),
        address: address ? formatAddress(address) : null,
        phone: contact?.phone ? formatPhone(contact.phone) : null,
      },
      title: document.title,
      client: { name: content.client.name, document: content.client.document },
      professional: content.professional,
      signedAt,
      revokedAt: document.revokedAt,
      revokedBy: {
        client: document.revokedByClient,
        userName: document.revokedBy?.name ?? null,
      },
      reason: document.revokeReason,
      pdfSha256: document.pdfSha256,
      timeZone: company.timezone,
      generatedAt: new Date(),
    });
    const pdf = await pdfmake.createPdf(definition).getBuffer();

    // Mesma ação do download do PDF assinado (nova ação exigiria migration);
    // `details` diz qual dos dois documentos foi baixado.
    await this.auditService.record({
      companyId,
      ...actor,
      action: AuditAction.TERM_PDF_DOWNLOADED,
      entityType: "TERM",
      entityId: document.id,
      clientId: document.clientId,
      ip,
      details: { document: "REVOCATION_RECEIPT" },
    });
    return pdf;
  }

  /**
   * O PDF desistiu: assinado, sem arquivo e a última tarefa de geração está
   * FAILED sem outra na fila. A tela usa para oferecer "gerar de novo".
   */
  async isPdfFailed(document: PdfCheck): Promise<boolean> {
    if (!hasPdf(document.status) || document.pdfGeneratedAt) return false;
    const { active, latest } = await this.generateJobState(document.id);
    return !active && latest === "FAILED";
  }

  /**
   * Põe a geração do PDF na fila de novo (depois de a tarefa desistir). Só
   * quando falta o PDF de um termo assinado e não há tarefa na fila; senão 409.
   */
  async retry(id: string, currentUser: AuthenticatedUser): Promise<void> {
    const document = await this.prisma.termDocument.findFirst({
      where: { id, companyId: currentUser.companyId },
      select: { id: true, status: true, pdfGeneratedAt: true },
    });
    if (!document) throw new NotFoundException("Documento não encontrado");
    if (!hasPdf(document.status) || document.pdfGeneratedAt) {
      throw new ConflictException(NO_RETRY);
    }
    const { active } = await this.generateJobState(document.id);
    if (active) throw new ConflictException(NO_RETRY);

    await this.jobQueue.enqueue(GENERATE_PDF_JOB, { documentId: document.id });
  }

  // Uma consulta: se há tarefa de geração na fila e a situação da mais recente.
  private async generateJobState(
    documentId: string,
  ): Promise<{ active: boolean; latest: string | null }> {
    const [row] = await this.prisma.$queryRaw<
      { active: boolean | null; latest: string | null }[]
    >`
      SELECT bool_or(status IN ('PENDING', 'RUNNING')) AS active,
             (array_agg(status::text ORDER BY "createdAt" DESC))[1] AS latest
      FROM background_jobs
      WHERE type = ${GENERATE_PDF_JOB} AND payload->>'documentId' = ${documentId}`;
    return { active: row?.active ?? false, latest: row?.latest ?? null };
  }
}
