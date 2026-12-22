import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from "class-validator";
import { PaginationQueryDto } from "../../../common/dto/pagination-query.dto";
import {
  CLUB_SUBSCRIPTION_STATUSES,
  type ClubSubscriptionStatus,
} from "../club-status";

export class FindClubsQueryDto extends PaginationQueryDto {
  /** Busca parcial, sem diferenciar acentos nem maiúsculas. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  search?: string;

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

export class FindClubSubscriptionsQueryDto extends PaginationQueryDto {
  /** Nome do cliente. */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  search?: string;

  @IsOptional()
  @IsIn(CLUB_SUBSCRIPTION_STATUSES)
  status?: ClubSubscriptionStatus;

  @IsOptional()
  @IsUUID()
  clubId?: string;
}
