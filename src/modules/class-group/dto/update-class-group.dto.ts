import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsUUID,
  ValidateNested,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";
import { ClassGroupDayDto } from "./class-group-day.dto";
import {
  CLASS_GROUP_CAPACITY_MAX,
  CLASS_GROUP_CAPACITY_MIN,
  CLASS_GROUP_DAYS_MAX,
  CLASS_GROUP_NAME_MAX,
} from "./create-class-group.dto";

// O serviço não muda (preço, planos e comissão dependem dele): enviá-lo aqui é
// recusado pela validação. Horários e profissional mudam só sem vínculo (ver
// ClassGroupService.update).
export class UpdateClassGroupDto {
  /**
   * Todos os horários da turma (substituem os de hoje). Um horário só sai ou
   * muda de início se não tiver aluno fixo nem aula marcada.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(CLASS_GROUP_DAYS_MAX)
  @ValidateNested({ each: true })
  @Type(() => ClassGroupDayDto)
  days?: ClassGroupDayDto[];

  /** Outro profissional: só com a turma sem aluno fixo nem aula marcada. */
  @IsOptional()
  @IsUUID("all")
  professionalId?: string;

  /** `null` remove o nome. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CLASS_GROUP_NAME_MAX)
  name?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(CLASS_GROUP_CAPACITY_MIN)
  @Max(CLASS_GROUP_CAPACITY_MAX)
  capacity?: number;

  /** Inativar impede novos encaixes; reativar confere de novo serviço, profissional e horários. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
