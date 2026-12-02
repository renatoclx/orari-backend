import { Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsDate,
  IsOptional,
  IsUUID,
  ValidateNested,
} from "class-validator";
import { RecurringDayDto } from "./recurring-day.dto";

// Troca de turma: o aluno da recorrência (avulsa ou de plano) passa para outra
// turma do mesmo serviço, com os dias dela (a mesma quantidade de hoje).
export class ChangeClassGroupDto {
  @IsUUID()
  classGroupId!: string;

  /** Dias na turma nova, casados um a um com os de hoje (na ordem da semana). */
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RecurringDayDto)
  days!: RecurringDayDto[];

  /** A partir de qual dia (data, no calendário da empresa); sem ela, de agora. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;
}
