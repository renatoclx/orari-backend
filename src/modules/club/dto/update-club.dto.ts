import { Transform, Type } from "class-transformer";
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { WeekDay } from "../../../../generated/prisma/enums";
import { ClubBenefitDto, ClubPriceDto } from "./create-club.dto";

// Ausente não altera; null só é aceito na descrição (limpa o texto).
const IfPresent = () =>
  ValidateIf((_: object, value: unknown) => value !== undefined);

/**
 * Escrito por extenso, e não com PartialType: os padrões do cadastro (comissão
 * 100, mostrar no app) voltariam a valer a cada edição que não os informasse.
 */
export class UpdateClubDto {
  @IfPresent()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @IfPresent()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsEnum(WeekDay, { each: true })
  weekDays?: WeekDay[];

  @IfPresent()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionPercent?: number;

  @IfPresent()
  @IsBoolean()
  showInApp?: boolean;

  @IfPresent()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ClubBenefitDto)
  benefits?: ClubBenefitDto[];

  @IfPresent()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ClubPriceDto)
  prices?: ClubPriceDto[];

  @IfPresent()
  @IsBoolean()
  isActive?: boolean;

  /**
   * Leva a mudança a quem já assina: no mensal, a partir do próximo mês; no
   * adiantado, só quando renovar.
   */
  @IfPresent()
  @IsBoolean()
  applyToCurrent?: boolean;
}
