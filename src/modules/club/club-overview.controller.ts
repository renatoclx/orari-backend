import { Controller, Get, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Feature } from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { ClubOverviewService } from "./club-overview.service";
import {
  ClubAwayQueryDto,
  ClubOverviewQueryDto,
} from "./dto/club-overview-query.dto";

// Clube → Visão geral. Só leitura.
@ApiTags("Clube de Assinaturas")
@ApiBearerAuth()
@Feature("club")
@Roles(UserType.ADMIN)
@Controller("club-overview")
export class ClubOverviewController {
  constructor(private readonly overviewService: ClubOverviewService) {}

  @Get()
  @ApiOperation({
    summary: "Números do clube",
    description:
      "`period`: no período (`from`, `to`, AAAA-MM-DD no fuso da empresa, pontas incluídas; padrão: mês atual). `today`: a situação de hoje. `usage`: por clube, sempre nos últimos 30 dias, um mês pago de cada assinante, as visitas pelo preço normal e as comissões delas.",
  })
  overview(
    @Query() query: ClubOverviewQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.overviewService.overview(query, user.companyId);
  }

  @Get("away")
  @ApiOperation({
    summary: "Assinantes sumidos (paginado)",
    description:
      "Podem usar o clube, entraram há 30 dias ou mais, não foram atendidos nos últimos 30 dias e não têm horário marcado. Do mais sumido ao menos.",
  })
  away(
    @Query() query: ClubAwayQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.overviewService.away(query, user.companyId);
  }
}
