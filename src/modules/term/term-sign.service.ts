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
import { SignInPersonDto, VerifyIdentityDto } from "./dto/sign-in-person.dto";
import { readFrozenContent } from "./term-frozen-content";
import type { TermSignatureStyleValue } from "./dto/term-signature-style";
import { validateSignatureImage } from "./term-signature-image";
import { afterSignature } from "./term-status";

const NOT_FOUND = "Documento não encontrado";
const LOCKED =
  "Muitas tentativas erradas. Aguarde 15 minutos para tentar de novo.";
const MAX_ATTEMPTS = 3;
const LOCK_MS = 15 * 60 * 1000;

/**
 * Quem age sobre o termo: usuário do painel/app do profissional (userId) ou
 * conta do cliente no app (clientAccountId). Exatamente um dos dois vem preenchido.
 */
export type TermActor = {
  companyId: string;
  userId: string | null;
  clientAccountId: string | null;
};

/** Ator de quem entrou como usuário da empresa. */
export function actorFromUser(user: AuthenticatedUser): TermActor {
  return { companyId: user.companyId, userId: user.id, clientAccountId: null };
}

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
    // PANEL no painel; APP quando o profissional assina pelo app.
    method: "PANEL" | "APP" = "PANEL",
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
        "Só o profissional responsável assina este documento",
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
        method,
        // Assinaturas salvas antes da opção digitada não têm forma: eram desenhadas.
        style: person.signatureStyle ?? "DRAWN",
        // Já está cifrada (Minha assinatura); o termo guarda a cópia do momento.
        image: person.signatureImage,
      },
      actorFromUser(user),
      ip,
      userAgent,
    );
  }

  /**
   * Passo "Confirme seus dados" da assinatura presencial: confere CPF e
   * nascimento sem assinar. Usa o mesmo contador e a mesma trava da assinatura.
   */
  async verifyIdentity(
    documentId: string,
    dto: VerifyIdentityDto,
    actor: TermActor,
  ): Promise<{ ok: true }> {
    await this.checkIdentity(documentId, dto, actor);
    return { ok: true };
  }

  /**
   * Assinatura do cliente: presencial (aparelho da empresa) ou pelo app dele.
   * Confere CPF e nascimento com
   * os dados congelados no envio (mesma conferência do passo anterior, que
   * pode ter sido burlado); 3 erros seguidos bloqueiam por 15 minutos.
   * Devolve a nova situação do termo.
   */
  async signClient(
    documentId: string,
    dto: SignInPersonDto,
    actor: TermActor,
    method: "IN_PERSON" | "APP",
    ip?: string,
    userAgent?: string,
  ): Promise<TermStatus> {
    const { document, content } = await this.checkIdentity(
      documentId,
      dto,
      actor,
    );

    validateSignatureImage(dto.image);
    const checkedItems = this.checkedKeys(content.checkItems, dto.checkedItems);

    return this.prisma.$transaction((tx) =>
      this.completeSignature(
        tx,
        document,
        {
          role: "CLIENT",
          method,
          style: dto.style ?? "DRAWN",
          image: this.cryptoService.encrypt(dto.image),
          checkedItems,
        },
        actor,
        ip,
        userAgent,
      ),
    );
  }

  /**
   * Conferência única de CPF e nascimento (verificar e assinar). Confere o CPF
   * primeiro; erro conta tentativa e o que atinge o limite bloqueia (429).
   * Acerto zera os erros anteriores.
   */
  private async checkIdentity(
    documentId: string,
    dto: VerifyIdentityDto,
    actor: TermActor,
  ) {
    const document = await this.prisma.termDocument.findFirst({
      where: { id: documentId, companyId: actor.companyId },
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
      throw this.lockedError();
    }

    // Termo que não aguarda o cliente responde 409 antes de contar tentativa.
    afterSignature(document.status, "CLIENT");

    const content = readFrozenContent(this.cryptoService, document.content);
    const mismatch =
      digits(dto.document) !== digits(content.client.document)
        ? ("DOCUMENT_MISMATCH" as const)
        : dto.birthDate !== content.client.birthDate
          ? ("BIRTH_DATE_MISMATCH" as const)
          : null;
    if (mismatch) {
      const attemptsLeft = await this.registerFailedAttempt(document.id, now);
      // Esse erro esgotou as tentativas: já está bloqueado.
      if (attemptsLeft === 0) throw this.lockedError();
      const subject =
        mismatch === "DOCUMENT_MISMATCH"
          ? "O CPF informado não confere"
          : "A data de nascimento não confere";
      const remaining =
        attemptsLeft === 1
          ? "Resta 1 tentativa."
          : `Restam ${attemptsLeft} tentativas.`;
      // Corpo extra (reason, attemptsLeft) para a tela, como missingFields.
      throw new BadRequestException({
        statusCode: 400,
        error: "Bad Request",
        message: `${subject} com o cadastro do cliente. ${remaining}`,
        reason: mismatch,
        attemptsLeft,
      });
    }
    // Acertou: os erros anteriores deixam de contar.
    if (document.clientAttempts > 0 || document.clientLockedUntil) {
      await this.prisma.termDocument.update({
        where: { id: document.id },
        data: { clientAttempts: 0, clientLockedUntil: null },
      });
    }
    return { document, content };
  }

  /** 429 com o motivo no corpo, para a tela distinguir de erro de dado. */
  private lockedError() {
    return new HttpException(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: "Too Many Requests",
        message: LOCKED,
        reason: "LOCKED",
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Fora da transação de propósito: a resposta é erro, e o erro desfaria a
   * contagem se ela estivesse na mesma transação. Devolve as tentativas que
   * sobram (0 = bloqueou agora).
   */
  private async registerFailedAttempt(
    documentId: string,
    now: Date,
  ): Promise<number> {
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
      return 0;
    }
    return MAX_ATTEMPTS - clientAttempts;
  }

  /** Só chaves que existem no termo, sem repetir e na ordem do termo. */
  private checkedKeys(items: { key: string }[], checked: string[]): string[] {
    const known = new Set(items.map((item) => item.key));
    if (checked.some((key) => !known.has(key))) {
      throw new BadRequestException("Item marcado não existe neste documento");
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
    actor: TermActor,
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
        // Nulo quando quem assinou foi a conta do cliente no app.
        panelUserId: actor.userId,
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
        companyId: actor.companyId,
        userId: actor.userId,
        // Sem usuário, a auditoria aponta a conta do cliente.
        ...(actor.clientAccountId && {
          clientAccountId: actor.clientAccountId,
        }),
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
      throw new ConflictException(
        "Este documento não aceita mais esta assinatura",
      );
    }
    return retry;
  }
}
