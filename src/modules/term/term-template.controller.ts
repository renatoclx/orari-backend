import {
  Body,
  Controller,
  Get,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Feature } from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { CreateTermTemplateDto } from "./dto/create-term-template.dto";
import { MergedFieldsQueryDto } from "./dto/merged-fields-query.dto";
import { FindTermTemplatesQueryDto } from "./dto/find-term-templates-query.dto";
import { UpdateTermTemplateDto } from "./dto/update-term-template.dto";
import { TermSendService } from "./term-send.service";
import { TermTemplateService } from "./term-template.service";

// Modelos são do ADMIN (todas as rotas). Sem DELETE: o modelo é inativado por isActive.
@ApiTags("Termos - Modelos")
@ApiBearerAuth()
@Feature("term-templates")
@Roles(UserType.ADMIN)
@Controller("term-templates")
export class TermTemplateController {
  constructor(
    private readonly templateService: TermTemplateService,
    private readonly sendService: TermSendService,
  ) {}

  @Post()
  create(
    @Body() dto: CreateTermTemplateDto,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
  ) {
    return this.templateService.create(dto, currentUser, ip);
  }

  @Get()
  findAll(
    @Query() query: FindTermTemplatesQueryDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.templateService.findAll(query, currentUser);
  }

  // Antes de ":id": a rota fixa não pode ser lida como um id. Serve ao envio, por isso "terms".
  @Get("merged-fields")
  @Feature("terms")
  mergedFields(
    @Query() query: MergedFieldsQueryDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.sendService.mergedFields(query.ids, currentUser);
  }

  @Get(":id")
  findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.templateService.findOne(id, currentUser);
  }

  @Patch(":id")
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateTermTemplateDto,
    @CurrentUser() currentUser: AuthenticatedUser,
    @Ip() ip: string,
  ) {
    return this.templateService.update(id, dto, currentUser, ip);
  }
}
