import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsOptional, IsUUID } from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/**
 * Colunas pelas quais a listagem de recorrências ordena. Sem sortBy, a ordem é
 * a do período (data inicial), que o histórico do cliente usa.
 */
export const RECURRING_SORT_KEYS = [
  "client",
  "professional",
  "service",
  "period",
  "status",
] as const;
export type RecurringSortKey = (typeof RECURRING_SORT_KEYS)[number];

export class FindRecurringAppointmentsQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(RECURRING_SORT_KEYS)
  sortBy?: RecurringSortKey;

  @IsOptional()
  @IsUUID()
  professionalId?: string;

  @IsOptional()
  @IsUUID()
  clientId?: string;

  // Query string chega como texto; @Type(() => Boolean) converteria "false" em true.
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
  })
  @IsBoolean()
  isActive?: boolean;
}
