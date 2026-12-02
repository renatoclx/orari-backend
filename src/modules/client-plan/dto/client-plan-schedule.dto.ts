import { Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsUUID,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import { RecurringDayDto } from "../../recurring-appointment/dto/recurring-day.dto";

// Agenda de um serviço do plano: quem atende e em quais dias e horários.
export class ClientPlanScheduleDto {
  @IsUUID()
  serviceId!: string;

  @IsUUID()
  professionalId!: string;

  /** Dias fixos; a agenda "a combinar" (flexible) não tem dias. */
  @ValidateIf((schedule: ClientPlanScheduleDto) => !schedule.flexible)
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RecurringDayDto)
  days!: RecurringDayDto[];

  /**
   * Agenda "a combinar": sem dias fixos, a clínica encaixa o aluno nas sessões
   * de turma do serviço, até a frequência do plano por semana (ver
   * business-rules/planos.md).
   */
  @IsOptional()
  @IsBoolean()
  flexible?: boolean;

  /**
   * Encaixa este serviço numa turma fixa: serviço e profissional precisam ser
   * os da turma, e os dias, horários dela (ver docs/turmas.md).
   */
  @IsOptional()
  @IsUUID()
  classGroupId?: string;
}
