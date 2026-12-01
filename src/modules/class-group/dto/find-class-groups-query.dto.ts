import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsDate,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de turmas ordena (padrão: nome). */
export const CLASS_GROUP_SORT_KEYS = [
  "name",
  "service",
  "professional",
  "capacity",
  "status",
] as const;
export type ClassGroupSortKey = (typeof CLASS_GROUP_SORT_KEYS)[number];

export class FindClassGroupsQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(CLASS_GROUP_SORT_KEYS)
  sortBy?: ClassGroupSortKey;

  /** Busca parcial pelo nome, sem diferenciar acentos nem maiúsculas. */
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

  @IsOptional()
  @IsUUID("all")
  serviceId?: string;

  @IsOptional()
  @IsUUID("all")
  professionalId?: string;

  /** Cadastradas a partir deste dia (AAAA-MM-DD, no fuso da empresa), incluído. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  /** Cadastradas até este dia (AAAA-MM-DD, no fuso da empresa), incluído. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}
