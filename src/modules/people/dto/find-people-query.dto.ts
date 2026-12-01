import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
} from "class-validator";
import { PeopleType } from "../../../../generated/prisma/enums";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de pessoas ordena (padrão: nome). */
export const PEOPLE_SORT_KEYS = [
  "name",
  "document",
  "birthDate",
  "profession",
  "status",
] as const;
export type PeopleSortKey = (typeof PEOPLE_SORT_KEYS)[number];

export class FindPeopleQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(PEOPLE_SORT_KEYS)
  sortBy?: PeopleSortKey;

  /** Busca parcial, sem diferenciar acentos nem maiúsculas. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  /** Busca exata pelo CPF (sem máscara). */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  document?: string;

  @IsOptional()
  @IsEnum(PeopleType)
  type?: PeopleType;

  /**
   * Sem o filtro, vêm ativas e inativas (o status sai do deletedAt). `true` traz
   * só as ativas; `false`, só as inativas.
   */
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
