import { IsNotEmpty, IsString, Matches, MaxLength } from "class-validator";
import { TERM_KEY_PATTERN } from "./term-field.dto";

export const CHECK_ITEM_LABEL_MAX = 500;

// Item de marcar ("li e concordo"), exibido junto da assinatura.
export class TermCheckItemDto {
  @IsString()
  @Matches(TERM_KEY_PATTERN)
  key!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(CHECK_ITEM_LABEL_MAX)
  label!: string;
}
