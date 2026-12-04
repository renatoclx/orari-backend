import {
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from "class-validator";
import { UserType } from "../../../../generated/prisma/enums";
import { Match } from "../../../common/validators/match.validator";
import { IsUserPassword } from "../decorators/is-user-password.decorator";

export class CreateUserDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsEmail()
  email!: string;

  @IsUserPassword()
  password!: string;

  /**
   * Confirmação, opcional: quando enviada, precisa ser igual à senha. Usado
   * apenas na validação; nunca é persistido.
   */
  // Opcional desde 2026-12-04: o ADMIN cria a senha de outra pessoa e a vê ao
  // digitar (botão de mostrar), então a tela não pede a repetição. Continua
  // aceita para não quebrar quem ainda a envia. Ver docs/auth.md.
  @IsOptional()
  @Match("password")
  passwordConfirmation?: string;

  @IsEnum(UserType)
  type!: UserType;

  /**
   * Obrigatório para SUPER_ADMIN. Para ADMIN, se informado, deve ser a própria
   * empresa.
   */
  // A regra depende de quem está autenticado e por isso fica no UserService.
  @IsOptional()
  @IsUUID()
  companyId?: string;

  /**
   * Pessoa que o usuário representa: profissional (dá acesso à anamnese) ou
   * funcionário. Deve ser uma pessoa ativa do tipo PROFESSIONAL ou EMPLOYEE da
   * empresa do usuário; no PATCH, `null` desfaz o vínculo.
   */
  // A checagem no banco (tipo, empresa, vínculo único) fica no UserService.
  @IsOptional()
  @IsUUID()
  peopleId?: string | null;

  /**
   * Telefone com DDD (máscara e +55 são aceitos): o login do usuário
   * PROFESSIONAL no app, como o cliente entra. Obrigatório nele e só dele; o
   * formato e a unicidade são conferidos no UserService.
   */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string | null;
}
