import { Body, Controller, Ip, Post, Headers } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import {
  Feature,
  FeatureAction,
} from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { PreviewTermsDto } from "./dto/preview-terms.dto";
import { SendTermsDto } from "./dto/send-terms.dto";
import { TermSendService } from "./term-send.service";

// Termos enviados são do ADMIN (painel). Outras rotas entram nas próximas etapas.
@ApiTags("Termos")
@ApiBearerAuth()
@Feature("terms")
@Roles(UserType.ADMIN)
@Controller("terms")
export class TermController {
  constructor(private readonly sendService: TermSendService) {}

  // Prévia do texto preenchido; POST, mas só lê (por isso a ação é "create" explícita).
  @Post("preview")
  @FeatureAction("create")
  preview(
    @Body() dto: PreviewTermsDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.sendService.preview(dto, currentUser);
  }

  @Post()
  send(
    @Body() dto: SendTermsDto,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
    @Headers("user-agent") userAgent?: string,
  ) {
    return this.sendService.send(dto, currentUser, ip, userAgent);
  }
}
