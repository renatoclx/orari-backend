import { Type } from "class-transformer";
import { IsDate, IsOptional, IsUUID } from "class-validator";

export class ClubMemberQueryDto {
  @IsUUID()
  clientId!: string;
}

/** O clube do cliente cobre este horário? (antes de marcar ou de alterar) */
export class ClubCoverageQueryDto extends ClubMemberQueryDto {
  @IsUUID()
  serviceId!: string;

  @Type(() => Date)
  @IsDate()
  startAt!: Date;

  /** Ao alterar: o crédito deste agendamento não conta como gasto. */
  @IsOptional()
  @IsUUID()
  appointmentId?: string;
}
