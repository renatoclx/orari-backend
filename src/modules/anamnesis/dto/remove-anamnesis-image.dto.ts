import { Transform } from "class-transformer";
import { IsNotEmpty, IsString, MaxLength } from "class-validator";

/** Motivo da remoção da foto, gravado na auditoria. */
export class RemoveAnamnesisImageDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: "Informe o motivo da remoção" })
  @MaxLength(500, { message: "O motivo aceita até 500 caracteres" })
  reason!: string;
}
