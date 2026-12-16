import { Transform } from "class-transformer";
import { IsString, Length } from "class-validator";

/** Motivo do cancelamento ou da revogação, gravado no termo. */
export class TermReasonDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @Length(3, 500, { message: "O motivo deve ter de 3 a 500 caracteres" })
  reason!: string;
}
