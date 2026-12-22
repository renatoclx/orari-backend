import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { Cron, CronExpression } from "@nestjs/schedule";
import type { Prisma } from "../../../generated/prisma/client";
import { PaymentStatus } from "../../../generated/prisma/enums";
import {
  CLUB_EVENTS,
  type ClubPaymentChangedEvent,
} from "../../common/events/club-events";
import { localDateOf } from "../../common/time/time-zone";
import { PrismaService } from "../../prisma/prisma.service";
import { PaymentService } from "../payment/payment.service";
import {
  addDays,
  anchorFor,
  type MonthRange,
  monthsFrom,
} from "./club.calculations";
import {
  type ClubCycleState,
  type ClubState,
  type ClubTermState,
  cyclesOf,
  isUpfrontUnpaid,
  termOn,
  todayOf,
  toleranceOf,
} from "./club-state";
import { suspendedSince } from "./club-status";
import { ClubUsageService } from "./club-usage.service";

/**
 * O andamento da assinatura: começa o adiantado na baixa, abre o mês e a
 * mensalidade na renovação e encerra no último dia. Roda na baixa (na hora) e a
 * cada 5 minutos (virada do dia). Repetir não muda nada: cada passo só acontece
 * se ainda não aconteceu, com a assinatura travada.
 */
@Injectable()
export class ClubLifecycleService {
  private readonly logger = new Logger(ClubLifecycleService.name);
  private isRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentService: PaymentService,
    private readonly usageService: ClubUsageService,
  ) {}

  // Sem `async: true`: quem deu a baixa espera, e a resposta já sai com o clube
  // reativado.
  @OnEvent(CLUB_EVENTS.paymentChanged)
  async onPaymentChanged({
    subscriptionIds,
  }: ClubPaymentChangedEvent): Promise<void> {
    for (const id of subscriptionIds) await this.syncOne(id);
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async handle(now = new Date()): Promise<void> {
    if (this.isRunning) {
      this.logger.warn("Execução anterior ainda em andamento");
      return;
    }
    this.isRunning = true;
    try {
      // Amanhã em UTC cobre o "hoje" de qualquer fuso; a conta certa, no
      // calendário da empresa, é a do sync.
      const horizon = addDays(localDateOf(now, "UTC"), 1);
      const due = await this.prisma.clubSubscription.findMany({
        where: {
          endedAt: null,
          OR: [
            { cycles: { none: { endDate: { gte: horizon } } } },
            { endDate: { lt: horizon } },
            // Baixa cujo anúncio se perdeu (a API caiu no meio).
            {
              terms: {
                some: {
                  billing: "UPFRONT",
                  payment: { status: PaymentStatus.PAID },
                  cycles: { none: {} },
                },
              },
            },
          ],
        },
        select: { id: true },
      });
      for (const { id } of due) await this.syncOne(id, now);
    } catch (error) {
      this.logger.error(
        "Falha ao atualizar as assinaturas do clube",
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.isRunning = false;
    }
  }

  // Uma assinatura com problema não impede as outras.
  private async syncOne(id: string, now = new Date()): Promise<void> {
    try {
      await this.prisma.$transaction((tx) => this.sync(tx, id, now));
    } catch (error) {
      this.logger.error(
        `Falha ao atualizar a assinatura ${id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Traz a assinatura para hoje e devolve o estado atualizado. */
  async sync(
    tx: Prisma.TransactionClient,
    id: string,
    now: Date,
  ): Promise<ClubState> {
    let state = await this.usageService.lock(tx, id);
    if (state.endedAt) return state;
    const today = todayOf(state, now);

    if (!state.cancelledAt) {
      const paid = state.terms.find(
        (term) =>
          term.billing === "UPFRONT" &&
          !isUpfrontUnpaid(term) &&
          cyclesOf(state, term.id).length === 0,
      );
      if (paid) state = await this.startUpfront(tx, state, paid, now);
      state = await this.renewMonthly(tx, state, today, now);
    }

    const waitingNext = state.terms.some(
      (term) => state.endDate && term.validFrom > state.endDate,
    );
    if (
      state.endDate &&
      state.endDate < today &&
      (state.cancelledAt || !waitingNext)
    ) {
      await tx.clubSubscription.update({
        where: { id },
        data: { endedAt: now, updatedAt: now },
      });
      return this.usageService.load(tx, id);
    }
    return state;
  }

  /** A baixa do adiantado: o prazo começa no dia pago (ou no combinado). */
  private async startUpfront(
    tx: Prisma.TransactionClient,
    state: ClubState,
    term: ClubTermState,
    now: Date,
  ): Promise<ClubState> {
    const lastCycle = state.cycles.at(-1);
    const start = [
      term.validFrom,
      localDateOf(term.payment!.paidAt ?? now, state.company.timezone),
      ...(lastCycle ? [addDays(lastCycle.endDate, 1)] : []),
    ].reduce((latest, date) => (date > latest ? date : latest));

    const appointments = await this.usageService.detach(
      tx,
      state,
      term.validFrom,
      now,
    );
    await this.usageService.releaseBeforeStart(tx, state, term.id, start);

    const months = monthsFrom(state.anchorDate, start, term.months);
    await tx.clubTerm.update({
      where: { id: term.id },
      data: { validFrom: start },
    });
    await tx.clubCycle.createMany({
      data: months.map((month) => ({
        ...month,
        subscriptionId: state.id,
        termId: term.id,
        paymentId: term.paymentId,
      })),
    });
    await tx.clubSubscription.update({
      where: { id: state.id },
      data: {
        startDate: lastCycle ? undefined : start,
        anchorDate: anchorFor(state.anchorDate, start),
        endDate: months.at(-1)!.endDate,
        updatedAt: now,
      },
    });
    await this.usageService.reserve(tx, state.id, appointments, now);
    return this.usageService.load(tx, state.id);
  }

  /**
   * Abre os meses do mensal que já começaram. Suspenso não gera mensalidade: a
   * dívida não cresce sem uso.
   */
  private async renewMonthly(
    tx: Prisma.TransactionClient,
    initial: ClubState,
    today: Date,
    now: Date,
  ): Promise<ClubState> {
    let state = initial;
    for (;;) {
      const last = state.cycles.at(-1);
      if (!last) return state;
      const next = addDays(last.endDate, 1);
      if (next > today) return state;
      // Com dívida vencida além da tolerância no dia da virada, não renova.
      if (suspendedSince(state, next)) return state;
      const start = this.restartDate(state, last, next, today);
      const term = termOn(state.terms, start);
      if (term?.billing !== "MONTHLY") return state;
      const [month] = monthsFrom(state.anchorDate, start, 1);
      state = await this.openMonth(tx, state, term, month, now);
    }
  }

  /**
   * O mês novo começa na sequência do anterior. Se o clube estava suspenso na
   * virada e a dívida foi paga depois, começa no dia do pagamento.
   */
  private restartDate(
    state: ClubState,
    last: ClubCycleState,
    next: Date,
    today: Date,
  ): Date {
    const tolerance = toleranceOf(state);
    const settled = state.cycles.flatMap(({ payment }) => {
      if (!payment?.dueDate || payment.status === PaymentStatus.PENDING) {
        return [];
      }
      if (addDays(payment.dueDate, tolerance) >= next) return [];
      const at = payment.paidAt ?? payment.updatedAt;
      return at ? [localDateOf(at, state.company.timezone)] : [];
    });
    return settled
      .filter((date) => date > last.endDate && date <= today)
      .reduce((latest, date) => (date > latest ? date : latest), next);
  }

  /** Abre um mês do mensal, com a mensalidade vencendo no primeiro dia. */
  async openMonth(
    tx: Prisma.TransactionClient,
    state: ClubState,
    term: Pick<ClubTermState, "id" | "monthlyPrice">,
    month: MonthRange,
    now: Date,
  ): Promise<ClubState> {
    const anchorDate = anchorFor(state.anchorDate, month.startDate);
    const moved = anchorDate.getTime() !== state.anchorDate.getTime();
    // O dia da renovação mudou: os meses à frente têm outras datas.
    const appointments = moved
      ? await this.usageService.detach(tx, state, month.startDate, now)
      : [];
    const paymentId = await this.paymentService.createForClub(tx, {
      companyId: state.companyId,
      clubSubscriptionId: state.id,
      amount: term.monthlyPrice,
      dueDate: month.startDate,
    });
    await tx.clubCycle.create({
      data: {
        ...month,
        subscriptionId: state.id,
        termId: term.id,
        paymentId,
      },
    });
    await tx.clubSubscription.update({
      where: { id: state.id },
      // O mensal não tem fim marcado (pode ter vindo de um adiantado).
      data: { anchorDate, endDate: null, updatedAt: now },
    });
    await this.usageService.reserve(tx, state.id, appointments, now);
    return this.usageService.load(tx, state.id);
  }
}
