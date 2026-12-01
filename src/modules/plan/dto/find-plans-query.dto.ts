import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
} from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de planos ordena (padrão: nome). */
export const PLAN_SORT_KEYS = ["name", "monthlyPrice", "status"] as const;
export type PlanSortKey = (typeof PLAN_SORT_KEYS)[number];

export class FindPlansQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(PLAN_SORT_KEYS)
  sortBy?: PlanSortKey;

  /** Busca parcial, sem diferenciar acentos nem maiúsculas. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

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
