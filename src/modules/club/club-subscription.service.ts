import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import { PaymentStatus, PeopleType } from "../../../generated/prisma/enums";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import type { PaginatedResult } from "../../common/interfaces/paginated-result.interface";
import { normalizeForSearch } from "../../common/text/normalize-for-search";
import { localDateOf } from "../../common/time/time-zone";
import { isUniqueConstraintViolation } from "../../prisma/prisma-errors";
import { PrismaService } from "../../prisma/prisma.service";
import { CompanyService } from "../company/company.service";
import { createClubRefundPayable } from "../payable/club-refund-payable";
import { PaymentMethodService } from "../payment-method/payment-method.service";
import { PaymentService } from "../payment/payment.service";
import { PeopleService } from "../people/people.service";
import {
  addDays,
  monthsFrom,
  suggestedRefund,
  toDateKey,
} from "./club.calculations";
import { balanceOf } from "./club-coverage";
import { ClubLifecycleService } from "./club-lifecycle.service";
import {
  type ClubState,
  clubStateInclude,
  currentTerm,
  cycleOn,
  cyclesOf,
  DEFAULT_TOLERANCE_DAYS,
  isUpfrontUnpaid,
  openMonthly,
  pendingTerm,
  termOn,
  todayOf,
} from "./club-state";
import {
  statusOf,
  statusWhere,
  suggestsCancel,
  suspendedSince,
} from "./club-status";
import {
  type ClubAppointment,
  ClubUsageService,
  toUncovered,
  type UncoveredAppointment,
} from "./club-usage.service";
import type {
  CancelClubSubscriptionDto,
  ChangeClubSubscriptionDto,
  CreateClubSubscriptionDto,
  EligibleAppointmentsQueryDto,
} from "./dto/club-subscription.dto";
import type { FindClubSubscriptionsQueryDto } from "./dto/find-clubs-query.dto";

const clubRulesInclude = {
  prices: true,
  benefits: {
    include: {
      services: { select: { service: { select: { id: true, name: true } } } },
    },
    orderBy: { position: "asc" },
  },
} satisfies Prisma.ClubInclude;

type ClubRules = Prisma.ClubGetPayload<{ include: typeof clubRulesInclude }>;
type ClubPriceRow = ClubRules["prices"][number];

// Aviso do fim do adiantado, que não renova sozinho.
const ENDS_SOON_DAYS = 15;

const parseDate = (value: string) => new Date(`${value}T00:00:00Z`);

// Desfaz a transação da prévia, levando o resultado para fora dela.
class PreviewRollback extends Error {
  constructor(readonly uncovered: ClubAppointment[]) {
    super("preview");
  }
}

interface CancelPlan {
  /** Sem devolução. */
  lastDay: Date;
  /** Encerra já: nada pago está em uso. */
  immediate: boolean;
  /** Só com adiantado pago e ainda em curso. */
  refund: {
    paid: Decimal;
    monthsUsed: number;
    fullMonthlyPrice: Decimal;
    suggested: Decimal;
    lastDay: Date;
    immediate: boolean;
  } | null;
}

/**
 * Assinaturas do clube: entrar, trocar e cancelar. Quem move a assinatura no
 * tempo (mês novo, começo e fim) é o ClubLifecycleService; aqui, cada ação
 * primeiro traz a assinatura para hoje e só então decide.
 */
@Injectable()
export class ClubSubscriptionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly companyService: CompanyService,
    private readonly peopleService: PeopleService,
    private readonly paymentService: PaymentService,
    private readonly paymentMethodService: PaymentMethodService,
    private readonly usageService: ClubUsageService,
    private readonly lifecycle: ClubLifecycleService,
  ) {}

  async findAll(
    { page, limit, search, status, clubId }: FindClubSubscriptionsQueryDto,
    companyId: string,
    now = new Date(),
  ): Promise<
    PaginatedResult<ReturnType<ClubSubscriptionService["toResponse"]>>
  > {
    const settings = await this.prisma.clubSettings.findUnique({
      where: { companyId },
    });
    const today = localDateOf(
      now,
      await this.companyService.getTimeZone(companyId),
    );
    const inClub = clubId
      ? (
          await this.currentClubs(
            { companyId, terms: { some: { clubId } } },
            today,
          )
        )
          .filter((row) => row.clubId === clubId)
          .map((row) => row.id)
      : [];
    const where: Prisma.ClubSubscriptionWhereInput = {
      companyId,
      client: search
        ? { normalizedName: { contains: normalizeForSearch(search) } }
        : undefined,
      AND: [
        status
          ? statusWhere(
              status,
              today,
              settings?.toleranceDays ?? DEFAULT_TOLERANCE_DAYS,
            )
          : {},
        clubId ? { id: { in: inClub } } : {},
      ],
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.clubSubscription.findMany({
        where,
        include: clubStateInclude,
        // As encerradas vão para o fim.
        orderBy: [
          { endedAt: { sort: "desc", nulls: "first" } },
          { client: { normalizedName: "asc" } },
          { id: "asc" },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.clubSubscription.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.toResponse(row, now)),
      total,
      page,
      limit,
    };
  }

  async findOne(id: string, companyId: string, now = new Date()) {
    const state = await this.prisma.clubSubscription.findFirst({
      where: { id, companyId },
      include: clubStateInclude,
    });
    if (!state) throw new NotFoundException("Assinatura não encontrada");
    return this.toResponse(state, now);
  }

  /** Assinantes de hoje em cada clube (as encerradas não contam). */
  async countByClub(
    companyId: string,
    clubIds: string[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (clubIds.length === 0) return counts;
    const today = localDateOf(
      new Date(),
      await this.companyService.getTimeZone(companyId),
    );
    const rows = await this.currentClubs({ companyId, endedAt: null }, today);
    for (const { clubId } of rows) {
      counts.set(clubId, (counts.get(clubId) ?? 0) + 1);
    }
    return counts;
  }

  // O clube de cada assinatura pelas regras em vigor (ou pelas da entrada):
  // quem trocou não aparece no clube antigo.
  private async currentClubs(
    where: Prisma.ClubSubscriptionWhereInput,
    today: Date,
  ): Promise<{ id: string; clubId: string }[]> {
    const rows = await this.prisma.clubSubscription.findMany({
      where,
      select: {
        id: true,
        terms: {
          select: { clubId: true, validFrom: true },
          orderBy: { validFrom: "asc" },
        },
      },
    });
    return rows.map(({ id, terms }) => ({
      id,
      clubId: (termOn(terms, today) ?? terms[0]).clubId,
    }));
  }

  /** Horários já marcados que o clube escolhido cobriria. */
  async eligibleAppointments(
    { clientId, priceId, startDate }: EligibleAppointmentsQueryDto,
    companyId: string,
    now = new Date(),
  ) {
    const club = await this.prisma.club.findFirst({
      where: { companyId, prices: { some: { id: priceId } } },
      include: clubRulesInclude,
    });
    const price = club?.prices.find((item) => item.id === priceId);
    if (!club || !price) throw new NotFoundException("Preço não encontrado");
    const start = parseDate(startDate);
    const timezone = await this.companyService.getTimeZone(companyId);

    // A assinatura que ainda não existe, com as regras do clube.
    const simulated = {
      startDate: start,
      anchorDate: start,
      endDate: null,
      endedAt: null,
      cancelledAt: null,
      company: { timezone, clubSettings: null },
      cycles: [],
      usages: [],
      terms: [
        {
          id: club.id,
          subscriptionId: "",
          clubId: club.id,
          club: { id: club.id, name: club.name },
          validFrom: start,
          billing: price.billing,
          months: price.months,
          monthlyPrice: price.monthlyPrice,
          fullMonthlyPrice: null,
          weekDays: club.weekDays,
          commissionPercent: club.commissionPercent,
          createdAt: now,
          paymentId: null,
          payment: null,
          benefits: club.benefits.map(({ clubId, ...benefit }) => ({
            ...benefit,
            termId: clubId,
          })),
        },
      ],
    };
    // No adiantado, só até o fim do prazo.
    const lastDay =
      price.billing === "UPFRONT"
        ? monthsFrom(start, start, price.months).at(-1)!.endDate
        : null;
    const appointments = (
      await this.usageService.findTransferable(
        this.prisma,
        companyId,
        clientId,
        now,
      )
    ).filter(
      ({ startAt }) => !lastDay || localDateOf(startAt, timezone) <= lastDay,
    );
    return this.usageService
      .split(simulated, appointments, now)
      .covered.map(
        ({ appointment: { id, startAt, service, professional } }) => ({
          id,
          startAt,
          service,
          professional,
        }),
      );
  }

  async create(
    dto: CreateClubSubscriptionDto,
    companyId: string,
    now = new Date(),
  ) {
    const client = await this.peopleService.findOne(dto.clientId, companyId);
    if (client.type !== PeopleType.CLIENT) {
      throw new BadRequestException("Escolha um cliente");
    }
    const today = localDateOf(
      now,
      await this.companyService.getTimeZone(companyId),
    );
    const startDate = parseDate(dto.startDate);
    if (startDate < today) {
      throw new BadRequestException("O começo não pode ser uma data passada");
    }
    const { club, price } = await this.findOffer(
      this.prisma,
      dto.clubId,
      dto.priceId,
      companyId,
    );
    // Conferidos antes de assinar: a lista pode ter mudado com a tela aberta.
    const eligible =
      dto.appointmentIds.length > 0
        ? await this.eligibleAppointments(dto, companyId, now)
        : [];
    if (
      dto.appointmentIds.some((id) => !eligible.some((item) => item.id === id))
    ) {
      throw new ConflictException(
        "Um dos horários não pode mais passar para o clube. Atualize a lista e escolha de novo",
      );
    }

    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const created = await tx.clubSubscription.create({
          data: {
            companyId,
            clientId: dto.clientId,
            startDate,
            anchorDate: startDate,
          },
        });
        await this.addTerm(tx, created, club, price, startDate);
        if (price.billing === "MONTHLY") {
          const state = await this.usageService.load(tx, created.id);
          const [month] = monthsFrom(startDate, startDate, 1);
          await this.lifecycle.openMonth(tx, state, state.terms[0], month, now);
        }
        const appointments = (
          await this.usageService.findTransferable(
            tx,
            companyId,
            dto.clientId,
            now,
          )
        ).filter((item) => dto.appointmentIds.includes(item.id));
        await this.usageService.reserve(tx, created.id, appointments, now);
        return created.id;
      });
      return this.findOne(id, companyId, now);
    } catch (error) {
      throw isUniqueConstraintViolation(error)
        ? new ConflictException("O cliente já participa de um clube")
        : error;
    }
  }

  async change(
    id: string,
    dto: ChangeClubSubscriptionDto,
    companyId: string,
    now = new Date(),
  ) {
    await this.findOne(id, companyId, now);
    await this.prisma.$transaction((tx) =>
      this.applyChange(tx, id, dto, companyId, now),
    );
    return this.findOne(id, companyId, now);
  }

  /**
   * O que a troca faria com os horários marcados. Faz a troca de verdade e
   * desfaz: a prévia nunca diverge da confirmação.
   */
  async previewChange(
    id: string,
    dto: ChangeClubSubscriptionDto,
    companyId: string,
    now = new Date(),
  ): Promise<{
    startsOn: string;
    uncoveredAppointments: UncoveredAppointment[];
  }> {
    await this.findOne(id, companyId, now);
    let startsOn = now;
    try {
      await this.prisma.$transaction(async (tx) => {
        const result = await this.applyChange(tx, id, dto, companyId, now);
        startsOn = result.startsOn;
        throw new PreviewRollback(result.uncovered);
      });
    } catch (error) {
      if (!(error instanceof PreviewRollback)) throw error;
      return {
        startsOn: toDateKey(startsOn),
        uncoveredAppointments: error.uncovered.map(toUncovered),
      };
    }
    throw new Error("A prévia precisa ser desfeita");
  }

  private async applyChange(
    tx: Prisma.TransactionClient,
    id: string,
    { clubId, priceId, when }: ChangeClubSubscriptionDto,
    companyId: string,
    now: Date,
  ): Promise<{ startsOn: Date; uncovered: ClubAppointment[] }> {
    const { club, price } = await this.findOffer(
      tx,
      clubId,
      priceId,
      companyId,
    );
    let state = await this.lifecycle.sync(tx, id, now);
    const today = todayOf(state, now);
    this.ensureRunning(state);
    const current = currentTerm(state, today);
    if (isUpfrontUnpaid(current)) {
      throw new ConflictException(
        "O adiantado ainda não foi pago. Para escolher outro clube, cancele a assinatura e inscreva de novo",
      );
    }
    const pending = pendingTerm(state, today);
    const last = state.terms.at(-1)!;
    if (!pending && last.id !== current.id) {
      throw new ConflictException(
        "O próximo prazo adiantado já foi pago. Troque quando ele terminar",
      );
    }

    if (when === "NOW") {
      if (current.billing === "UPFRONT") {
        throw new ConflictException(
          "No adiantado, a troca acontece no fim do prazo. Para mudar antes, cancele com devolução",
        );
      }
      if (openMonthly(state).length > 0) {
        throw new ConflictException(
          "Há mensalidade em aberto. Dê a baixa antes de trocar agora, ou troque na renovação",
        );
      }
      if ((cycleOn(state, today)?.startDate ?? state.startDate) >= today) {
        throw new ConflictException(
          "O mês do cliente começou hoje ou ainda vai começar. Escolha trocar na renovação",
        );
      }
    }
    const startsOn =
      when === "NOW" ? today : addDays(state.cycles.at(-1)!.endDate, 1);

    const appointments = await this.usageService.detach(
      tx,
      state,
      startsOn,
      now,
    );
    if (pending) await this.discardTerm(tx, pending);
    if (when === "NOW") {
      // O mês em andamento termina ontem, e o que sobrou dele se perde.
      await tx.clubCycle.update({
        where: { id: cycleOn(state, today)!.id },
        data: { endDate: addDays(today, -1) },
      });
    }
    await this.addTerm(tx, state, club, price, startsOn);
    if (when === "NOW" && price.billing === "MONTHLY") {
      state = await this.usageService.load(tx, id);
      const [month] = monthsFrom(state.anchorDate, today, 1);
      await this.lifecycle.openMonth(
        tx,
        state,
        state.terms.at(-1)!,
        month,
        now,
      );
    }
    const uncovered = await this.usageService.reserve(
      tx,
      id,
      appointments,
      now,
    );
    return { startsOn, uncovered };
  }

  /**
   * "Aplicar também aos assinantes atuais": no mensal, uma versão nova das
   * regras a partir do próximo mês. O adiantado fica como foi pago, e quem tem
   * troca marcada para outro clube segue com ela.
   */
  async applyClubToCurrent(
    tx: Prisma.TransactionClient,
    clubId: string,
    now = new Date(),
  ): Promise<void> {
    const club = await tx.club.findUniqueOrThrow({
      where: { id: clubId },
      include: clubRulesInclude,
    });
    const subscriptions = await tx.clubSubscription.findMany({
      where: { endedAt: null, cancelledAt: null, terms: { some: { clubId } } },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    for (const { id } of subscriptions) {
      const state = await this.lifecycle.sync(tx, id, now);
      if (state.endedAt) continue;
      const last = state.terms.at(-1)!;
      if (last.clubId !== clubId || last.billing !== "MONTHLY") continue;
      const pending = pendingTerm(state, todayOf(state, now));
      const from =
        pending?.validFrom ?? addDays(state.cycles.at(-1)!.endDate, 1);
      // Se o clube deixou de vender o mensal, quem já assina mantém o preço.
      const price =
        club.prices.find((item) => item.billing === "MONTHLY") ?? last;

      const appointments = await this.usageService.detach(tx, state, from, now);
      if (pending) await this.discardTerm(tx, pending);
      await this.addTerm(tx, state, club, price, from);
      await this.usageService.reserve(tx, id, appointments, now);
    }
  }

  async previewCancel(id: string, companyId: string, now = new Date()) {
    await this.findOne(id, companyId, now);
    return this.prisma.$transaction(async (tx) => {
      const state = await this.lifecycle.sync(tx, id, now);
      this.ensureRunning(state);
      const plan = this.cancelPlan(state, todayOf(state, now));
      const uncovered = async (lastDay: Date) =>
        (await this.usageService.upcomingAfter(tx, state, lastDay)).map(
          toUncovered,
        );
      return {
        lastDay: toDateKey(plan.lastDay),
        uncoveredAppointments: await uncovered(plan.lastDay),
        refund: plan.refund && {
          paid: plan.refund.paid.toFixed(2),
          monthsUsed: plan.refund.monthsUsed,
          fullMonthlyPrice: plan.refund.fullMonthlyPrice.toFixed(2),
          suggested: plan.refund.suggested.toFixed(2),
          lastDay: toDateKey(plan.refund.lastDay),
          uncoveredAppointments: await uncovered(plan.refund.lastDay),
        },
      };
    });
  }

  async cancel(
    id: string,
    dto: CancelClubSubscriptionDto,
    companyId: string,
    userId: string,
    now = new Date(),
  ) {
    await this.findOne(id, companyId, now);
    const refundAmount = new Decimal(dto.refundAmount ?? 0);
    const refunds = refundAmount.greaterThan(0);
    if (refunds) {
      if (!dto.paymentMethodId) {
        throw new BadRequestException("Informe como a devolução foi paga");
      }
      await this.paymentMethodService.findOne(dto.paymentMethodId, companyId);
    }

    await this.prisma.$transaction(async (tx) => {
      const state = await this.lifecycle.sync(tx, id, now);
      this.ensureRunning(state);
      const today = todayOf(state, now);
      const plan = this.cancelPlan(state, today);
      if (refunds && !plan.refund) {
        throw new BadRequestException("Só o adiantado pago tem devolução");
      }
      if (refunds && refundAmount.greaterThan(plan.refund!.paid)) {
        throw new BadRequestException(
          "A devolução não pode passar do valor pago",
        );
      }
      const { lastDay, immediate } = refunds ? plan.refund! : plan;

      await this.usageService.releaseAfter(tx, state, lastDay);
      // Adiantado que nunca começou: os horários dele voltam a ser normais.
      for (const term of state.terms) {
        if (isUpfrontUnpaid(term) && cyclesOf(state, term.id).length === 0) {
          await this.usageService.releaseBeforeStart(tx, state, term.id, null);
        }
      }
      await this.paymentService.cancelUpcomingForClub(tx, id, today);
      await tx.clubSubscription.update({
        where: { id },
        data: {
          endDate: lastDay,
          endedAt: immediate ? now : null,
          cancelledAt: now,
          cancelledById: userId,
          refundAmount: refunds ? refundAmount : null,
          updatedAt: now,
        },
      });
      if (refunds) {
        await createClubRefundPayable(tx, {
          companyId,
          description: `Devolução do ${currentTerm(state, today).club.name}: ${state.client.name}`,
          amount: refundAmount,
          paidAt: today,
          paymentMethodId: dto.paymentMethodId!,
          createdById: userId,
        });
      }
    });
    return this.findOne(id, companyId, now);
  }

  returnCredit(
    appointmentId: string,
    companyId: string,
    userId: string,
  ): Promise<void> {
    return this.usageService.returnCredit(
      this.prisma,
      appointmentId,
      companyId,
      userId,
    );
  }

  /**
   * Até quando o clube vale depois de cancelado. O que está pago é usado até o
   * fim; mês em aberto, suspensão e adiantado sem baixa encerram hoje.
   */
  private cancelPlan(state: ClubState, today: Date): CancelPlan {
    const upfrontTerms = state.terms.filter(
      (term) =>
        term.billing === "UPFRONT" &&
        !isUpfrontUnpaid(term) &&
        cyclesOf(state, term.id).some((cycle) => cycle.endDate >= today),
    );
    const thisMonth = cycleOn(state, today);
    if (upfrontTerms.length > 0) {
      const months = upfrontTerms.flatMap((term) => cyclesOf(state, term.id));
      const used = months.filter((month) => month.startDate <= today);
      const paid = upfrontTerms.reduce(
        (total, term) => total.plus(term.payment!.amount),
        new Decimal(0),
      );
      const [{ fullMonthlyPrice, monthlyPrice }] = upfrontTerms;
      const full = fullMonthlyPrice ?? monthlyPrice;
      return {
        lastDay: months.at(-1)!.endDate,
        immediate: false,
        refund: {
          paid,
          monthsUsed: used.length,
          fullMonthlyPrice: full,
          suggested: suggestedRefund(paid, used.length, full),
          lastDay: thisMonth?.endDate ?? today,
          immediate: !thisMonth,
        },
      };
    }

    // Antes de começar, o mês que conta é o primeiro.
    const month = thisMonth ?? state.cycles.find((c) => c.startDate > today);
    const inUse =
      month !== undefined && month.payment?.status !== PaymentStatus.PENDING;
    return {
      lastDay: inUse ? month.endDate : today,
      immediate: !inUse,
      refund: null,
    };
  }

  /** Clube ativo da empresa, com o preço escolhido dele. */
  private async findOffer(
    db: Prisma.TransactionClient,
    clubId: string,
    priceId: string,
    companyId: string,
  ): Promise<{ club: ClubRules; price: ClubPriceRow }> {
    const club = await db.club.findFirst({
      where: { id: clubId, companyId },
      include: clubRulesInclude,
    });
    if (!club) throw new NotFoundException("Clube não encontrado");
    if (!club.isActive) throw new ConflictException("Clube inativo");
    const price = club.prices.find((item) => item.id === priceId);
    if (!price) {
      throw new ConflictException(
        "Os preços do clube mudaram. Atualize a página e escolha de novo",
      );
    }
    return { club, price };
  }

  /**
   * Copia as regras do clube para a assinatura, valendo a partir da data. No
   * adiantado, já cria a cobrança do prazo, sem vencimento: ela não atrasa, só
   * não começa.
   */
  private async addTerm(
    tx: Prisma.TransactionClient,
    subscription: { id: string; companyId: string },
    club: ClubRules,
    price: Pick<ClubPriceRow, "billing" | "months" | "monthlyPrice">,
    validFrom: Date,
  ): Promise<void> {
    const paymentId =
      price.billing === "UPFRONT"
        ? await this.paymentService.createForClub(tx, {
            companyId: subscription.companyId,
            clubSubscriptionId: subscription.id,
            amount: price.monthlyPrice.times(price.months),
            dueDate: null,
          })
        : null;
    await tx.clubTerm.create({
      data: {
        subscriptionId: subscription.id,
        clubId: club.id,
        validFrom,
        billing: price.billing,
        months: price.months,
        monthlyPrice: price.monthlyPrice,
        fullMonthlyPrice:
          price.billing === "UPFRONT"
            ? club.prices.find((item) => item.billing === "MONTHLY")
                ?.monthlyPrice
            : null,
        weekDays: club.weekDays,
        commissionPercent: club.commissionPercent,
        paymentId,
        benefits: {
          create: club.benefits.map(
            ({ allServices, quantity, period, position, services }) => ({
              allServices,
              quantity,
              period,
              position,
              services: {
                create: services.map(({ service }) => ({
                  serviceId: service.id,
                })),
              },
            }),
          ),
        },
      },
    });
  }

  // Troca marcada que não vai mais acontecer (as reservas já foram soltas).
  private async discardTerm(
    tx: Prisma.TransactionClient,
    { id, paymentId }: { id: string; paymentId: string | null },
  ): Promise<void> {
    await tx.clubTerm.delete({ where: { id } });
    if (paymentId) await this.paymentService.discardForClub(tx, paymentId);
  }

  private ensureRunning(state: ClubState): void {
    if (state.endedAt || state.cancelledAt) {
      throw new ConflictException("A assinatura já foi cancelada ou terminou");
    }
  }

  private toResponse(state: ClubState, now: Date) {
    const today = todayOf(state, now);
    const term = currentTerm(state, today);
    const pending = state.cancelledAt ? undefined : pendingTerm(state, today);
    const status = statusOf(state, today);
    const since = status === "SUSPENDED" ? suspendedSince(state, today) : null;
    const lastCycle = state.cycles.at(-1);
    const awaiting = state.terms.find(
      (item) =>
        isUpfrontUnpaid(item) && item.payment?.status === PaymentStatus.PENDING,
    )?.payment;
    const open = openMonthly(state).at(0) ?? awaiting;
    // O saldo é o de hoje; antes de começar, o do primeiro dia.
    const day = today < state.startDate ? state.startDate : today;

    return {
      id: state.id,
      client: state.client,
      club: term.club,
      billing: term.billing,
      months: term.months,
      monthlyPrice: term.monthlyPrice.toFixed(2),
      weekDays: term.weekDays,
      status,
      startDate: toDateKey(state.startDate),
      endDate: state.endDate && toDateKey(state.endDate),
      renewsOn:
        (status === "ACTIVE" || status === "LATE") &&
        term.billing === "MONTHLY" &&
        lastCycle
          ? toDateKey(addDays(lastCycle.endDate, 1))
          : null,
      suspendedSince: since && toDateKey(since),
      suggestCancel: suggestsCancel(since, today),
      endsSoon:
        status === "ACTIVE" &&
        !pending &&
        state.endDate !== null &&
        addDays(state.endDate, -ENDS_SOON_DAYS) <= today,
      pendingChange: pending
        ? {
            clubName: pending.club.name,
            validFrom: toDateKey(pending.validFrom),
          }
        : null,
      openPayment: open
        ? {
            id: open.id,
            amount: open.amount.toFixed(2),
            dueDate: open.dueDate && toDateKey(open.dueDate),
            isOverdue: open.dueDate !== null && open.dueDate < today,
          }
        : null,
      balances:
        status === "ENDED"
          ? []
          : term.benefits.map((benefit) => {
              const balance = balanceOf(state, benefit, day);
              return { ...balance, periodEnd: toDateKey(balance.periodEnd) };
            }),
    };
  }
}
