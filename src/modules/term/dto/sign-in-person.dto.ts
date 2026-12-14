import { IsArray, IsIn, IsOptional, IsString, Matches } from "class-validator";
import {
  TERM_SIGNATURE_STYLES,
  type TermSignatureStyleValue,
} from "./term-signature-style";

/** Assinatura do cliente no aparelho da empresa ("Assinar neste aparelho"). */
export class SignInPersonDto {
  // Só dígitos: a tela tira a máscara; a conferência é com o CPF do envio.
  @Matches(/^\d{11}$/, { message: "Informe o CPF com 11 dígitos" })
  document!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: "Informe a data de nascimento",
  })
  birthDate!: string;

  // O conteúdo (PNG, tamanho) é conferido por validateSignatureImage.
  @IsString()
  image!: string;

  // Ausente = DRAWN (clientes antigos só desenham).
  @IsOptional()
  @IsIn(TERM_SIGNATURE_STYLES)
  style?: TermSignatureStyleValue;

  // Chaves dos itens que o cliente marcou; os itens são opcionais (pode vir vazia).
  @IsArray()
  @IsString({ each: true })
  checkedItems!: string[];
}
