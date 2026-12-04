import { IsOptional } from "class-validator";
import { Match } from "../../../common/validators/match.validator";
import { IsUserPassword } from "../decorators/is-user-password.decorator";

export class ResetPasswordDto {
  @IsUserPassword()
  newPassword!: string;

  /**
   * Confirmação, opcional: quando enviada, precisa ser igual à senha. Usado
   * apenas na validação; nunca é persistido.
   */
  // Opcional desde 2026-12-04, pelo mesmo motivo do cadastro (o ADMIN vê a
  // senha que digita). A troca da própria senha (auth) continua exigindo.
  @IsOptional()
  @Match("newPassword")
  newPasswordConfirmation?: string;
}
