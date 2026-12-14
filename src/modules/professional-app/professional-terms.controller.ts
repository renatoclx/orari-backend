import {
  Body,
  Controller,
  Get,
  Headers,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import {
  Feature,
  FeatureAction,
} from "../../common/decorators/feature.decorator";
import { ProfessionalApp } from "../../common/decorators/professional-app.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { SaveSignatureDto } from "../term/dto/save-signature.dto";
import { MySignatureService } from "../term/my-signature.service";
import { TermAppService } from "../term/term-app.service";
import { ProfessionalLinkService } from "./professional-link.service";

// Termos para assinar e "Minha assinatura" no app do profissional. Todas as
// rotas pedem só "ver" no plano: assinar é sempre do próprio profissional.
@ApiTags("App do profissional - Termos")
@ApiBearerAuth()
@Feature("terms")
@FeatureAction("view")
@ProfessionalApp()
@Roles(UserType.PROFESSIONAL, UserType.ADMIN)
@Controller("professional-app")
export class ProfessionalTermsController {
  constructor(
    private readonly terms: TermAppService,
    private readonly mySignature: MySignatureService,
    private readonly link: ProfessionalLinkService,
  ) {}

  @Get("terms")
  @ApiOperation({
    summary: "Termos do profissional que esperam a assinatura dele",
  })
  async findAll(@CurrentUser() currentUser: AuthenticatedUser) {
    const professionalId = await this.link.requireProfessionalId(currentUser);
    return this.terms.findPendingOfProfessional(currentUser, professionalId);
  }

  @Get("terms/:id")
  @ApiOperation({
    summary: "Termo do profissional",
    description: "Termo de outro profissional: 404.",
  })
  async findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    const professionalId = await this.link.requireProfessionalId(currentUser);
    return this.terms.findOneOfProfessional(id, currentUser, professionalId);
  }

  @Post("terms/:id/sign")
  @ApiOperation({
    summary: "Assinar o termo pelo app",
    description:
      "Usa a assinatura salva em Minha assinatura (sem ela, 400). Cancelado ou já assinado: 409.",
  })
  async sign(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
    @Headers("user-agent") userAgent?: string,
  ) {
    const professionalId = await this.link.requireProfessionalId(currentUser);
    return this.terms.signAsProfessional(
      id,
      currentUser,
      professionalId,
      ip,
      userAgent,
    );
  }

  @Get("my-signature")
  @ApiOperation({ summary: "Minha assinatura" })
  getMySignature(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.mySignature.get(currentUser);
  }

  @Put("my-signature")
  @ApiOperation({ summary: "Salvar minha assinatura" })
  async saveMySignature(
    @Body() dto: SaveSignatureDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    await this.mySignature.save(currentUser, dto.image, dto.style);
    // Devolve o que ficou salvo, no mesmo formato do GET.
    return this.mySignature.get(currentUser);
  }
}
