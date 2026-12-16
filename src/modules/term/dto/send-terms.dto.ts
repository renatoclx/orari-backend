import { IsBoolean, IsOptional } from "class-validator";
import { PreviewTermsDto } from "./preview-terms.dto";

export class SendTermsDto extends PreviewTermsDto {
  // Assina como profissional já no envio (só vale para o profissional logado).
  @IsOptional()
  @IsBoolean()
  signNow?: boolean;
}
