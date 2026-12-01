import { IsIn, IsOptional } from "class-validator";
import { SORT_DIRS, type SortDir } from "../sort/build-order-by";
import {
  NAME_STATUS_SORT_KEYS,
  type NameStatusSortKey,
} from "../sort/common-orders";
import { PaginationQueryDto } from "./pagination-query.dto";

/**
 * Paginação com o `sortDir` comum às listagens que ordenam por coluna. O
 * `sortBy` fica em cada DTO, com `@IsIn` das colunas que aquela listagem aceita.
 */
export class SortedPaginationQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(SORT_DIRS)
  sortDir?: SortDir;
}

/** Listagens só com nome e status ordenáveis (padrão: nome A→Z). */
export class NameStatusSortedQueryDto extends SortedPaginationQueryDto {
  @IsOptional()
  @IsIn(NAME_STATUS_SORT_KEYS)
  sortBy?: NameStatusSortKey;
}
