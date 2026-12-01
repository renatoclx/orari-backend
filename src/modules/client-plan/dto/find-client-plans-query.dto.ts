import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsUUID } from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de contratações ordena (padrão: cliente). */
export const CLIENT_PLAN_SORT_KEYS = [
  "client",
  "plan",
  "period",
  "total",
] as const;
export type ClientPlanSortKey = (typeof CLIENT_PLAN_SORT_KEYS)[number];

export const CLIENT_PLAN_STATUSES = ["active", "cancelled", "ended"] as const;
export type ClientPlanStatus = (typeof CLIENT_PLAN_STATUSES)[number];

export class FindClientPlansQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(CLIENT_PLAN_SORT_KEYS)
  sortBy?: ClientPlanSortKey;

  @IsOptional()
  @IsUUID()
  clientId?: string;

  @IsOptional()
  @IsUUID()
  planId?: string;

  /**
   * Situação da contratação, com "hoje" no fuso da empresa. active: não
   * cancelada e com data final a partir de hoje (inclui as que ainda vão
   * começar); cancelled: com data de cancelamento; ended: não cancelada e com
   * data final antes de hoje. Sem o filtro, todas.
   */
  @ApiPropertyOptional({ enum: CLIENT_PLAN_STATUSES })
  @IsOptional()
  @IsIn(CLIENT_PLAN_STATUSES)
  status?: ClientPlanStatus;
}
