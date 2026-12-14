import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import {
  AuditAction,
  TermSignMethod,
  TermSignerRole,
  TermStatus,
} from "../../../generated/prisma/enums";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import type { JobQueue } from "../../common/jobs/job-queue";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { AuditService } from "../audit/audit.service";
import { SignInPersonDto } from "./dto/sign-in-person.dto";
import { readFrozenContent } from "./term-frozen-content";
import type { TermSignatureStyleValue } from "./dto/term-signature-style";
import { validateSignatureImage } from "./term-signature-image";
import { afterSignature } from "./term-status";

const NOT_FOUND = "Termo não encontrado";
const MISMATCH = "Dados não conferem";
const LOCKED = "Muitas tentativas. Tente de novo em 15 minutos";
const MAX_ATTEMPTS = 3;
const LOCK_MS = 15 * 60 * 1000;

/** O que se grava de uma assinatura, além do termo e do papel. */
type SignatureData = {
  role: TermSignerRole;
  method: TermSignMethod;
  style: TermSignatureStyleValue;
  image: string;
  checkedItems?: string[];
};

/** Só dígitos: o CPF congelado pode ter vindo com pontuação do cadastro. */
const digits = (value: string) => value.replace(/\D/g, "");

/**
 * Assinaturas dos termos: do profissional (painel) e do cliente (presencial).
 * A assinatura, a mudança de situação, a auditoria e a tarefa do PDF nascem
 * (ou somem) juntas, na mesma transação.
 */
@Injectable()
export class TermSignService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoService: AnamnesisCryptoService,
    private readonly auditService: AuditService,
    @Inject(JOB_QUEUE) private readonly jobQueue: JobQueue,
  ) {}

  /**
   * Assinatura do profissional no painel, com a assinatura salva em "Minha
   * assinatura". Recebe a transação de quem chama (o envio com "assinar agora"
   * usa a mesma do envio). Devolve a nova situação do termo.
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
    if (!document) throw new NotFoundException(NOT_FOUND);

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
      select: { signatureImage: true, signatureStyle: true },
    });
    if (!person?.signatureImage) {
      throw new BadRequestException("Cadastre sua assinatura antes de assinar");
    }

    return this.completeSignature(
      tx,
      document,
      {
        role: "PROFESSIONAL",
        method: "PANEL",
        // Assinaturas salvas antes da opção digitada não têm forma: eram desenhadas.
        style: person.signatureStyle ?? "DRAWN",
        // Já está cifrada (Minha assinatura); o termo guarda a cópia do momento.
        image: person.signatureImage,
      },
      user,
      ip,
      userAgent,
    );
  }

  /**
   * Assinatura do cliente no aparelho da empresa. Confere CPF e nascimento com
   * os dados congelados no envio; 3 erros seguidos bloqueiam por 15 minutos.
   * Devolve a nova situação do termo.
   */
  async signInPerson(
    documentId: string,
    dto: SignInPersonDto,
    user: AuthenticatedUser,
    ip?: string,
    userAgent?: string,
  ): Promise<TermStatus> {
    const document = await this.prisma.termDocument.findFirst({
      where: { id: documentId, companyId: user.companyId },
      select: {
        id: true,
        status: true,
        clientId: true,
        content: true,
        clientAttempts: true,
        clientLockedUntil: true,
      },
    });
    if (!document) throw new NotFoundException(NOT_FOUND);

    const now = new Date();
    if (document.clientLockedUntil && document.clientLockedUntil > now) {
      throw new HttpException(LOCKED, HttpStatus.TOO_MANY_REQUESTS);
    }

    // Termo que não aguarda o cliente responde 409 antes de contar tentativa.
    afterSignature(document.status, "CLIENT");

    const content = readFrozenContent(this.cryptoService, document.content);
    const matches =
      digits(dto.document) === digits(content.client.document) &&
      dto.birthDate === content.client.birthDate;
    if (!matches) {
      await this.registerFailedAttempt(document.id, now);
      throw new BadRequestException(MISMATCH);
    }
    // Acertou: os erros anteriores deixam de contar.
    if (document.clientAttempts > 0 || document.clientLockedUntil) {
      await this.prisma.termDocument.update({
        where: { id: document.id },
        data: { clientAttempts: 0, clientLockedUntil: null },
      });
    }

    validateSignatureImage(dto.image);
    const checkedItems = this.checkedKeys(content.checkItems, dto.checkedItems);

    return this.prisma.$transaction((tx) =>
      this.completeSignature(
        tx,
        document,
        {
          role: "CLIENT",
          method: "IN_PERSON",
          style: dto.style ?? "DRAWN",
          image: this.cryptoService.encrypt(dto.image),
          checkedItems,
        },
        user,
        ip,
        userAgent,
      ),
    );
  }

  /**
   * Fora da transação de propósito: a resposta é erro, e o erro desfaria a
   * contagem se ela estivesse na mesma transação.
   */
  private async registerFailedAttempt(documentId: string, now: Date) {
    // Incremento no banco: duas tentativas juntas não contam como uma.
    const { clientAttempts } = await this.prisma.termDocument.update({
      where: { id: documentId },
      data: { clientAttempts: { increment: 1 } },
      select: { clientAttempts: true },
    });
    if (clientAttempts >= MAX_ATTEMPTS) {
      await this.prisma.termDocument.update({
        where: { id: documentId },
        data: {
          clientAttempts: 0,
          clientLockedUntil: new Date(now.getTime() + LOCK_MS),
        },
      });
    }
  }

  /** Só chaves que existem no termo, sem repetir e na ordem do termo. */
  private checkedKeys(items: { key: string }[], checked: string[]): string[] {
    const known = new Set(items.map((item) => item.key));
    if (checked.some((key) => !known.has(key))) {
      throw new BadRequestException("Item marcado não existe neste termo");
    }
    const chosen = new Set(checked);
    return items.map((item) => item.key).filter((key) => chosen.has(key));
  }

  /**
   * Passo comum às duas assinaturas: muda a situação, grava a assinatura,
   * cria a tarefa do PDF quando fica SIGNED e audita.
   */
  private async completeSignature(
    tx: Prisma.TransactionClient,
    document: { id: string; status: TermStatus; clientId: string },
    signature: SignatureData,
    user: AuthenticatedUser,
    ip?: string,
    userAgent?: string,
  ): Promise<TermStatus> {
    const next = await this.moveStatus(tx, document, signature.role);

    await tx.termSignature.create({
      data: {
        documentId: document.id,
        role: signature.role,
        method: signature.method,
        style: signature.style,
        image: signature.image,
        ip,
        userAgent,
        panelUserId: user.id,
        // Só a do cliente tem itens marcados (lista vazia = recusou todos).
        ...(signature.checkedItems && {
          checkedItems: signature.checkedItems,
        }),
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

  /**
   * Muda a situação só se ela ainda for a lida. Se a outra parte assinou no
   * meio (count 0), relê e tenta uma vez mais a partir da situação nova: as
   * duas assinaturas quase juntas terminam SIGNED uma única vez.
   */
  private async moveStatus(
    tx: Prisma.TransactionClient,
    document: { id: string; status: TermStatus },
    role: TermSignerRole,
  ): Promise<TermStatus> {
    // afterSignature recusa (409) o que não aceita esta assinatura, antes de gravar.
    const next = afterSignature(document.status, role);
    const first = await tx.termDocument.updateMany({
      where: { id: document.id, status: document.status },
      data: { status: next },
    });
    if (first.count === 1) return next;

    const fresh = await tx.termDocument.findUnique({
      where: { id: document.id },
      select: { status: true },
    });
    if (!fresh) throw new NotFoundException(NOT_FOUND);
    const retry = afterSignature(fresh.status, role);
    const second = await tx.termDocument.updateMany({
      where: { id: document.id, status: fresh.status },
      data: { status: retry },
    });
    if (second.count === 0) {
      throw new ConflictException("Este termo não aceita mais esta assinatura");
    }
    return retry;
  }
}
