import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import { AuditAction, TermStatus } from "../../../generated/prisma/enums";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import type { JobQueue } from "../../common/jobs/job-queue";
import { AuditService } from "../audit/audit.service";
import { afterSignature } from "./term-status";

/**
 * Assinaturas dos termos. Todo método recebe a transação de quem chama: a
 * assinatura, a mudança de situação, a auditoria e a tarefa do PDF nascem (ou
 * somem) juntas.
 */
@Injectable()
export class TermSignService {
  constructor(
    private readonly auditService: AuditService,
    @Inject(JOB_QUEUE) private readonly jobQueue: JobQueue,
  ) {}

  /**
   * Assinatura do profissional no painel, com a assinatura salva em "Minha
   * assinatura". Devolve a nova situação do termo.
   */
  async signAsProfessional(
    tx: Prisma.TransactionClient,
    documentId: string,
    user: AuthenticatedUser,
    ip?: string,
    userAgent?: string,
  ): Promise<TermStatus> {
    const document = await tx.termDocument.findFirst({
      where: { id: documentId, companyId: user.companyId },
      select: { id: true, status: true, professionalId: true, clientId: true },
    });
    if (!document) throw new NotFoundException("Termo não encontrado");

    // Só o próprio profissional assina; a secretária do painel não assina por ele.
    const account = await tx.user.findUnique({
      where: { id: user.id },
      select: { peopleId: true },
    });
    if (!account?.peopleId || account.peopleId !== document.professionalId) {
      throw new ForbiddenException(
        "Só o profissional responsável assina este termo",
      );
    }

    const person = await tx.people.findUnique({
      where: { id: account.peopleId },
      select: { signatureImage: true },
    });
    if (!person?.signatureImage) {
      throw new BadRequestException("Cadastre sua assinatura antes de assinar");
    }

    // Recusa (409) antes de gravar quando o termo já não aceita esta assinatura.
    const next = afterSignature(document.status, "PROFESSIONAL");

    // Só muda se a situação ainda for a lida: duas assinaturas simultâneas não
    // sobrescrevem uma à outra nem criam duas tarefas de PDF.
    const { count } = await tx.termDocument.updateMany({
      where: { id: document.id, status: document.status },
      data: { status: next },
    });
    if (count === 0) {
      throw new ConflictException("Este termo não aceita mais esta assinatura");
    }

    await tx.termSignature.create({
      data: {
        documentId: document.id,
        role: "PROFESSIONAL",
        method: "PANEL",
        // Já está cifrada (Minha assinatura); o termo guarda a cópia do momento.
        image: person.signatureImage,
        ip,
        userAgent,
        panelUserId: user.id,
      },
    });

    if (next === "SIGNED") {
      await this.jobQueue.enqueue(
        "term.generate-pdf",
        { documentId: document.id },
        tx,
      );
    }

    await this.auditService.record(
      {
        companyId: user.companyId,
        userId: user.id,
        action: AuditAction.TERM_SIGNED,
        entityType: "TERM",
        entityId: document.id,
        clientId: document.clientId,
        ip,
      },
      tx,
    );

    return next;
  }
}
