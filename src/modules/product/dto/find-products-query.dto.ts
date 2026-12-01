import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de produtos ordena (padrão: nome). */
export const PRODUCT_SORT_KEYS = [
  "name",
  "category",
  "salePrice",
  "margin",
  "stock",
  "status",
] as const;
export type ProductSortKey = (typeof PRODUCT_SORT_KEYS)[number];

export class FindProductsQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(PRODUCT_SORT_KEYS)
  sortBy?: ProductSortKey;

  /** Busca parcial pelo nome ou pelo SKU, sem diferenciar acentos nem maiúsculas. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  search?: string;

  @IsOptional()
  @IsUUID("all")
  categoryId?: string;

  @IsOptional()
  @IsUUID("all")
  supplierId?: string;

  // Query string chega como texto; @Type(() => Boolean) converteria "false" em true.
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
  })
  @IsBoolean()
  isActive?: boolean;

  /** `true`: só os produtos com o estoque atual abaixo do mínimo. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === "true") return true;
    if (value === "false") return false;
    return value;
  })
  @IsBoolean()
  lowStock?: boolean;
}
