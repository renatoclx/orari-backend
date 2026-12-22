import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from "class-validator";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export class EligibleAppointmentsQueryDto {
  @IsUUID()
  clientId!: string;

  @IsUUID()
  priceId!: string;

  /** aaaa-mm-dd. */
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true })
  startDate!: string;
}

export class CreateClubSubscriptionDto extends EligibleAppointmentsQueryDto {
  @IsUUID()
  clubId!: string;

  /** Horários já marcados que passam para o clube. */
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  appointmentIds: string[] = [];
}

export class ChangeClubSubscriptionDto {
  @IsUUID()
  clubId!: string;

  @IsUUID()
  priceId!: string;

  @IsIn(["RENEWAL", "NOW"])
  when!: "RENEWAL" | "NOW";
}

export class CancelClubSubscriptionDto {
  /** Só no adiantado; vazio ou zero = sem devolução. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  refundAmount?: number | null;

  /** Obrigatório quando há devolução. */
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string;
}

export class ClubSettingsDto {
  @IsInt()
  @Min(0)
  @Max(30)
  toleranceDays!: number;
}
