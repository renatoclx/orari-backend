import { Type } from "class-transformer";
import { IsDate, IsEnum, IsOptional, IsUUID } from "class-validator";
import { TermStatus } from "../../../../generated/prisma/enums";
import { PaginationQueryDto } from "../../../common/dto/pagination-query.dto";

export class FindTermsQueryDto extends PaginationQueryDto {
  /** Termos deste cliente (aba "Termos" do histórico). */
  @IsOptional()
  @IsUUID("all")
  clientId?: string;

  /** Termos de um mesmo envio (a tela do lote). */
  @IsOptional()
  @IsUUID("all")
  batchId?: string;

  @IsOptional()
  @IsEnum(TermStatus)
  status?: TermStatus;

  /** Início do período do envio, incluído. Como na auditoria: data e hora completas (o fuso é da tela). */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  /** Fim do período do envio, incluído. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}
