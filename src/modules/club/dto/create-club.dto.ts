import { Transform, Type } from "class-transformer";
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import {
  ClubBenefitPeriod,
  ClubBilling,
  WeekDay,
} from "../../../../generated/prisma/enums";

const trim = ({ value }: { value: unknown }) =>
  typeof value === "string" ? value.trim() : value;

export class ClubBenefitDto {
  /** Todos os serviços da empresa; `serviceIds` fica vazio. */
  @IsBoolean()
  allServices!: boolean;

  @IsArray()
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  serviceIds!: string[];

  /** Vazio = à vontade. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99)
  quantity?: number | null;

  @IsEnum(ClubBenefitPeriod)
  period!: ClubBenefitPeriod;
}

export class ClubPriceDto {
  @IsEnum(ClubBilling)
  billing!: ClubBilling;

  /** 1 no mensal; de 2 a 24 no adiantado (conferido no service). */
  @IsInt()
  @Min(1)
  @Max(24)
  months!: number;

  /** Por mês, também no adiantado. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(999999.99)
  monthlyPrice!: number;
}

export class CreateClubDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsEnum(WeekDay, { each: true })
  weekDays!: WeekDay[];

  /** Percentual da comissão normal pago nos atendimentos do clube. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionPercent: number = 100;

  @IsBoolean()
  showInApp: boolean = true;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ClubBenefitDto)
  benefits!: ClubBenefitDto[];

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ClubPriceDto)
  prices!: ClubPriceDto[];
}
