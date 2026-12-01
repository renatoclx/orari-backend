import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsOptional } from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de empresas ordena (padrão: razão social). */
export const COMPANY_SORT_KEYS = [
  "corporateReason",
  "fantasyName",
  "document",
  "subdomain",
  "status",
] as const;
export type CompanySortKey = (typeof COMPANY_SORT_KEYS)[number];

export class FindCompaniesQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(COMPANY_SORT_KEYS)
  sortBy?: CompanySortKey;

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
