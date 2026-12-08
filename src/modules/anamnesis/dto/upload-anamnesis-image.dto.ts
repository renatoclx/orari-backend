import { IsUUID } from "class-validator";

/** Campo de texto do envio da foto (os arquivos vêm em image e thumb). */
export class UploadAnamnesisImageDto {
  @IsUUID()
  clientId!: string;
}
