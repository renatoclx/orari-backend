import { Injectable, OnModuleInit } from "@nestjs/common";
import {
  ClientMessageKind,
  NotificationCategory,
  TermSignerRole,
  TermStatus,
  UserType,
} from "../../../generated/prisma/enums";
import { JobRunner } from "../../common/jobs/job-runner";
import { PrismaService } from "../../prisma/prisma.service";
import { AnamnesisCryptoService } from "../anamnesis/anamnesis-crypto.service";
import { NotificationDispatcher } from "../notification/notification-dispatcher.service";
import { ClientNotifierService } from "../portal/client-notifier.service";
import { readFrozenContent } from "./term-frozen-content";

export const NOTIFY_JOB = "term.notify";

/**
 * Avisos do envio de um termo (um por documento): o cliente no app e o
 * profissional na caixa de avisos, ambos com push. Roda em segundo plano,
 * criado na transação do envio.
 */
@Injectable()
export class TermNotifyService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoService: AnamnesisCryptoService,
    private readonly clientNotifier: ClientNotifierService,
    private readonly dispatcher: NotificationDispatcher,
    private readonly jobRunner: JobRunner,
  ) {}

  onModuleInit(): void {
    this.jobRunner.register({
      type: NOTIFY_JOB,
      handle: (payload) => this.notify(String(payload.documentId)),
    });
  }

  /**
   * Tratador da tarefa. Idempotente (a tarefa pode rodar duas vezes): o aviso do
   * cliente só nasce se ainda não existe e o do profissional é barrado pelo
   * `dedupeKey` do despachante.
   */
  async notify(documentId: string): Promise<void> {
    const document = await this.prisma.termDocument.findFirst({
      where: { id: documentId },
      select: {
        id: true,
        companyId: true,
        professionalId: true,
        status: true,
        title: true,
        content: true,
        company: { select: { fantasyName: true, corporateReason: true } },
        client: { select: { clientAccountId: true } },
        signatures: { select: { role: true } },
      },
    });
    // Cancelado entre o envio e a tarefa: não há mais o que assinar.
    if (!document || document.status === TermStatus.CANCELLED) return;

    const { companyId } = document;
    const place =
      document.company.fantasyName ?? document.company.corporateReason;
    const accountId = document.client.clientAccountId;

    if (accountId) {
      const url = `/app/menu/termos/${document.id}`;
      const already = await this.prisma.clientMessage.findFirst({
        where: {
          clientAccountId: accountId,
          kind: ClientMessageKind.TERM,
          url,
        },
        select: { id: true },
      });
      if (!already) {
        await this.clientNotifier.notify({
          accountId,
          companyId,
          kind: ClientMessageKind.TERM,
          title: "Novo documento para assinar",
          body: `${place} enviou "${document.title}".`,
          url,
        });
      }
    }

    // "Assinar e enviar": o profissional já assinou, não há nada a pedir a ele.
    const professionalSigned = document.signatures.some(
      (signature) => signature.role === TermSignerRole.PROFESSIONAL,
    );
    if (professionalSigned) return;

    const users = await this.prisma.user.findMany({
      where: {
        peopleId: document.professionalId,
        companyId,
        deletedAt: null,
      },
      select: { id: true, type: true },
    });
    if (users.length === 0) return;

    const { client } = readFrozenContent(this.cryptoService, document.content);
    // O ADMIN abre o painel; o profissional, o app (mesma regra dos avisos de agenda).
    const groups = [
      { type: "admin", url: `/termos/${document.id}` },
      { type: "other", url: `/app/termos/${document.id}` },
    ];
    for (const group of groups) {
      const ids = users
        .filter(
          (user) => (user.type === UserType.ADMIN) === (group.type === "admin"),
        )
        .map((user) => user.id);
      if (ids.length === 0) continue;
      await this.dispatcher.notify({
        companyId,
        userIds: ids,
        category: NotificationCategory.TERM,
        title: "Documento para assinar",
        body: `"${document.title}" de ${client.name}.`,
        url: group.url,
        dedupeKey: `term:${document.id}`,
        // A tela bloqueada é pública: o push não leva o nome do cliente.
        push: {
          title: "Documento para assinar",
          body: "Você tem um documento para assinar.",
        },
      });
    }
  }
}
