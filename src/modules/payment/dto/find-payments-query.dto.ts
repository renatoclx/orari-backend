import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsOptional,
  IsUUID,
} from "class-validator";
import { PaymentStatus } from "../../../../generated/prisma/enums";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de pagamentos ordena (padrão: vencimento). */
export const PAYMENT_SORT_KEYS = ["dueDate", "amount", "paidAt"] as const;
export type PaymentSortKey = (typeof PAYMENT_SORT_KEYS)[number];

export class FindPaymentsQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(PAYMENT_SORT_KEYS)
  sortBy?: PaymentSortKey;

  @IsOptional()
  @IsEnum(PaymentStatus)
  status?: PaymentStatus;

  @IsOptional()
  @IsUUID()
  appointmentId?: string;

  /** Pagamentos de uma contratação de plano (integral ou parcelas mensais). */
  @IsOptional()
  @IsUUID()
  clientPlanId?: string;

  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;

  /**
   * Pagamentos do cliente, venham de agendamento ou de contratação de plano.
   */
  @IsOptional()
  @IsUUID()
  clientId?: string;

  /** Pagamentos dos agendamentos de uma recorrência. */
  @IsOptional()
  @IsUUID()
  recurringAppointmentId?: string;

  /**
   * true: só atrasados (PENDING com vencimento antes de hoje, no fuso da
   * empresa); false: só os que não estão atrasados.
   */
  // Query string chega como texto; @Type(() => Boolean) converteria "false" em true.
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
  })
  @IsBoolean()
  overdue?: boolean;

  /**
   * Período de vencimento, com as duas pontas incluídas (ex.: o que vence no
   * mês).
   */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  dueFrom?: Date;

  /** Fim do período de vencimento, incluído. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  dueTo?: Date;

  /**
   * Com período: inclui também os atrasados de antes dele e os pendentes sem
   * vencimento, para nada que precisa ser cobrado sumir da tela (padrão do mês
   * em Contas a receber). Sem período, não muda nada.
   */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
  })
  @IsBoolean()
  includeOpen?: boolean;
}
