import { IsIn, IsOptional, IsUUID, Matches } from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

// Período em dias do relógio da empresa (AAAA-MM-DD), pontas incluídas, pela
// data do atendimento; sem período, o mês atual. Profissional opcional.
export class CommissionSummaryQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: "Informe a data inicial no formato AAAA-MM-DD",
  })
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: "Informe a data final no formato AAAA-MM-DD",
  })
  to?: string;

  @IsOptional()
  @IsUUID(undefined, { message: "Profissional inválido" })
  professionalId?: string;
}

/** Colunas pelas quais a lista de comissões ordena (sem ela, data mais recente). */
export const COMMISSION_SORT_KEYS = [
  "date",
  "client",
  "service",
  "base",
  "amount",
] as const;
export type CommissionSortKey = (typeof COMMISSION_SORT_KEYS)[number];

// Atendimento a atendimento: os mesmos filtros, paginado.
export class CommissionListQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(COMMISSION_SORT_KEYS)
  sortBy?: CommissionSortKey;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: "Informe a data inicial no formato AAAA-MM-DD",
  })
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: "Informe a data final no formato AAAA-MM-DD",
  })
  to?: string;

  @IsOptional()
  @IsUUID(undefined, { message: "Profissional inválido" })
  professionalId?: string;
}
