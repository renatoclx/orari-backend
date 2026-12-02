import { Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsUUID,
  ValidateNested,
} from "class-validator";
import { RecurringDayDto } from "./recurring-day.dto";

// Agenda de plano: dias fixos que passam a ser "a combinar". As aulas futuras
// desses dias são canceladas e a cota da semana a combinar cresce o mesmo tanto.
export class ReleaseToFlexibleDto {
  /** Dias (com horário) da recorrência que deixam de ser fixos. */
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RecurringDayDto)
  days!: RecurringDayDto[];
}

// Agenda a combinar de plano: parte da cota vira dias fixos (numa turma ou em
// horário livre), a partir de hoje. A cota diminui o mesmo tanto.
export class FixFlexibleDaysDto {
  @IsUUID()
  professionalId!: string;

  /** Turma em que os dias fixos entram (os dias são horários dela). */
  @IsOptional()
  @IsUUID()
  classGroupId?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RecurringDayDto)
  days!: RecurringDayDto[];
}
