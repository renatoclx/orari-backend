import { IsString } from "class-validator";

// O conteúdo (PNG, tamanho) é conferido por validateSignatureImage.
export class SaveSignatureDto {
  @IsString()
  image!: string;
}
