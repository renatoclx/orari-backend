import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from "class-validator";
import { SortedPaginationQueryDto } from "../../../common/dto/sorted-pagination-query.dto";

/** Colunas pelas quais a listagem de usuários ordena (padrão: nome). */
export const USER_SORT_KEYS = ["name", "email", "status"] as const;
export type UserSortKey = (typeof USER_SORT_KEYS)[number];

export class FindUsersQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(USER_SORT_KEYS)
  sortBy?: UserSortKey;

  /**
   * Filtro disponível ao SUPER_ADMIN; para ADMIN, só a própria empresa é
   * aceita.
   */
  @IsOptional()
  @IsUUID()
  companyId?: string;

  /** Busca parcial pelo nome, sem diferenciar maiúsculas (acentos contam). */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;
}
