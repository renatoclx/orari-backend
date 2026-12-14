import { Body, Controller, Get, HttpCode, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Feature } from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { SaveSignatureDto } from "./dto/save-signature.dto";
import { MySignatureService } from "./my-signature.service";

// Arquivo à parte de /terms para a rota fixa não colidir com /terms/:id.
@ApiTags("Termos - Minha assinatura")
@ApiBearerAuth()
@Feature("terms")
@Roles(UserType.ADMIN)
@Controller("terms/my-signature")
export class MySignatureController {
  constructor(private readonly mySignatureService: MySignatureService) {}

  @Get()
  get(@CurrentUser() currentUser: AuthenticatedUser) {
    return this.mySignatureService.get(currentUser);
  }

  @Put()
  @HttpCode(204)
  async save(
    @Body() dto: SaveSignatureDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ): Promise<void> {
    await this.mySignatureService.save(currentUser, dto.image, dto.style);
  }
}
