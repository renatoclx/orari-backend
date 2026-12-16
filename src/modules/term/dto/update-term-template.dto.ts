import { PartialType } from "@nestjs/swagger";
import { IsBoolean, IsOptional } from "class-validator";
import { CreateTermTemplateDto } from "./create-term-template.dto";

// O conteúdo (título, texto, campos e itens) vai completo e vira uma nova
// versão; renomear, descrever e inativar não criam versão.
export class UpdateTermTemplateDto extends PartialType(CreateTermTemplateDto) {
  /** Inativar impede novos usos; o que já foi assinado continua acessível. */
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
