import { Type } from "class-transformer";
import {
  ArrayMinSize,
  IsArray,
  IsDate,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from "class-validator";
import { RecurringDayDto } from "./recurring-day.dto";

/**
 * Outra turma do mesmo serviço em que o cliente também entra (ex.: segunda
 * numa turma, quinta em outra). Vira uma recorrência própria, com o mesmo
 * cliente, serviço, período e observação; o profissional é o da turma.
 */
export class OtherClassGroupDto {
  @IsUUID()
  classGroupId!: string;

  @IsUUID()
  professionalId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RecurringDayDto)
  days!: RecurringDayDto[];
}

// A empresa vem do usuário autenticado. A recorrência sempre nasce ativa.
export class CreateRecurringAppointmentDto {
  @IsUUID()
  clientId!: string;

  @IsUUID()
  professionalId!: string;

  @IsUUID()
  serviceId!: string;

  @Type(() => Date)
  @IsDate()
  startDate!: Date;

  /** Obrigatória, sem limite de duração (ex.: um ano); não pode vir antes de startDate. */
  @Type(() => Date)
  @IsDate()
  endDate!: Date;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  note?: string;

  /**
   * Encaixa a recorrência numa turma fixa: serviço e profissional precisam ser
   * os da turma, e cada dia, um dos horários dela (ver docs/turmas.md).
   */
  @IsOptional()
  @IsUUID()
  classGroupId?: string;

  /**
   * Outras turmas do mesmo serviço, além de `classGroupId` (que passa a ser
   * obrigatório): tudo é gravado junto, ou nada.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => OtherClassGroupDto)
  otherClassGroups?: OtherClassGroupDto[];

  /** Sem dias, a recorrência não reserva horário nenhum. */
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RecurringDayDto)
  days!: RecurringDayDto[];
}
