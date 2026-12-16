import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { TermCheckItemDto } from "./term-check-item.dto";
import { TermFieldDto } from "./term-field.dto";

export const MAX_FIELDS = 30;
export const MAX_CHECK_ITEMS = 20;
export const TEMPLATE_NAME_MAX = 100;
export const TEMPLATE_DESCRIPTION_MAX = 1000;
export const TITLE_MAX = 200;
export const SUBTITLE_MAX = 200;

// A empresa não é informada: o modelo pertence à empresa do usuário autenticado.
export class CreateTermTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(TEMPLATE_NAME_MAX)
  name!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(TEMPLATE_DESCRIPTION_MAX)
  description?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(TITLE_MAX)
  title!: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(SUBTITLE_MAX)
  subtitle?: string;

  /** JSON do editor; a estrutura é conferida por validateTermBody no serviço. */
  @IsObject()
  body!: object;

  @IsArray()
  @ArrayMaxSize(MAX_FIELDS)
  @ValidateNested({ each: true })
  @Type(() => TermFieldDto)
  fields!: TermFieldDto[];

  @IsArray()
  @ArrayMaxSize(MAX_CHECK_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => TermCheckItemDto)
  checkItems!: TermCheckItemDto[];
}
