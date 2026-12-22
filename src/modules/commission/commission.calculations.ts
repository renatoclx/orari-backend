import { CommissionType, PaymentStatus } from "../../../generated/prisma/enums";
import { Decimal } from "../../../generated/prisma/internal/prismaNamespace";

// Duas casas decimais, com a metade arredondada para cima (como nos pacotes).
const roundMoney = (value: Decimal) =>
  value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/** O que a conta da base lê de um atendimento concluído. */
export interface CommissionSource {
  /** Pagamento próprio (avulso, recorrência, turma avulsa). */
  payment: {
    amount: Decimal;
    status: PaymentStatus;
    deletedAt: Date | null;
  } | null;
  /** Contratação, quando o atendimento é sessão de pacote. */
  clientPlanId: string | null;
}

/**
 * Valor de uma sessão do pacote (opção A, decidida em 2026-11-10): o total
 * contratado ÷ as sessões geradas na contratação. Os agendamentos nunca são
 * apagados (o cancelado continua), então a conta é estável.
 */
export function packageSessionValue(totalAmount: Decimal, sessions: number) {
  return sessions > 0
    ? roundMoney(totalAmount.dividedBy(sessions))
    : new Decimal(0);
}

/**
 * Base da comissão: a sessão do pacote; senão, o pagamento do atendimento
 * (ativo e não cancelado); sem ele, o preço do serviço (o avulso que ainda vai
 * ser cobrado na comanda).
 */
export function commissionBase(
  source: CommissionSource,
  servicePrice: Decimal | null,
  sessionValue: Decimal | null,
): Decimal {
  if (source.clientPlanId) return sessionValue ?? new Decimal(0);
  const { payment } = source;
  if (
    payment &&
    payment.deletedAt === null &&
    payment.status !== PaymentStatus.CANCELLED
  ) {
    return payment.amount;
  }
  return servicePrice ?? new Decimal(0);
}

/** Percentual da base ou o valor fixo da regra. */
export function commissionAmount(
  type: CommissionType,
  rate: Decimal,
  base: Decimal,
): Decimal {
  return type === CommissionType.FIXED
    ? rate
    : roundMoney(base.times(rate).dividedBy(100));
}

/**
 * Regra da comissão no atendimento do clube: o percentual do clube sobre a
 * comissão normal, inclusive a de valor fixo (40% a 80% do clube = 32%).
 */
export const clubRate = (rate: Decimal, clubPercent: Decimal | null) =>
  clubPercent ? roundMoney(rate.times(clubPercent).dividedBy(100)) : rate;

/** O que a conta do "pago pelo cliente" lê de uma comissão. */
export interface PaidSource {
  base: Decimal;
  payment: { status: PaymentStatus; deletedAt: Date | null } | null;
  /** Contratação da sessão de pacote: total e o já recebido (PAID). */
  plan: { total: Decimal; paid: Decimal } | null;
  /** Atendimento do clube: o cliente paga pela mensalidade. */
  fromClub: boolean;
}

/**
 * Quanto da base o cliente já pagou: avulso, a base inteira com o pagamento
 * PAID (senão zero); sessão de pacote, a base na proporção do que a
 * contratação já recebeu.
 */
export function clientPaidFor({
  base,
  payment,
  plan,
  fromClub,
}: PaidSource): Decimal {
  if (fromClub) return base;
  if (plan) {
    if (plan.total.isZero()) return new Decimal(0);
    const ratio = Decimal.min(1, plan.paid.dividedBy(plan.total));
    return roundMoney(base.times(ratio));
  }
  return payment?.status === PaymentStatus.PAID && payment.deletedAt === null
    ? base
    : new Decimal(0);
}
