import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
} from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de serviços ordena (padrão: nome). */
export const SERVICE_SORT_KEYS = [
  "name",
  "price",
  "duration",
  "status",
] as const;
export type ServiceSortKey = (typeof SERVICE_SORT_KEYS)[number];

export class FindServicesQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(SERVICE_SORT_KEYS)
  sortBy?: ServiceSortKey;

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
