import { IsOptional, Matches } from "class-validator";
import { PaginationQueryDto } from "../../../common/dto/pagination-query.dto";

// Período em dias do relógio da empresa (AAAA-MM-DD), pontas incluídas; sem
// período, o mês atual.
export class ClubOverviewQueryDto {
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
}

// Quem está sumindo: é a situação de hoje, sem período.
export class ClubAwayQueryDto extends PaginationQueryDto {}
