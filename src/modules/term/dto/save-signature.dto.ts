import { IsIn, IsOptional, IsString } from "class-validator";
import {
  TERM_SIGNATURE_STYLES,
  type TermSignatureStyleValue,
} from "./term-signature-style";

// O conteúdo (PNG, tamanho) é conferido por validateSignatureImage.
export class SaveSignatureDto {
  @IsString()
  image!: string;

  // Ausente = DRAWN (clientes antigos só desenham).
  @IsOptional()
  @IsIn(TERM_SIGNATURE_STYLES)
  style?: TermSignatureStyleValue;
}
