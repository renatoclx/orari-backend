import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
} from "class-validator";

// Chave estável do campo (usada no texto) e rótulo mostrado a quem preenche.
export const TERM_KEY_PATTERN = /^[a-z0-9_-]{1,40}$/;
export const FIELD_LABEL_MAX = 60;
export const FIELD_TYPES = ["TEXT", "DATE"] as const;

export class TermFieldDto {
  @IsString()
  @Matches(TERM_KEY_PATTERN)
  key!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(FIELD_LABEL_MAX)
  label!: string;

  @IsIn(FIELD_TYPES)
  type!: (typeof FIELD_TYPES)[number];

  @IsBoolean()
  required!: boolean;
}
