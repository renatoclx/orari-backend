import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import {
  Feature,
  FeatureAction,
} from "../../common/decorators/feature.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { ClientPlanService } from "./client-plan.service";
import {
  ClientPlanPageDto,
  ClientPlanResponseDto,
} from "./dto/client-plan-response.dto";
import {
  ChangeClientPlanDto,
  CreateClientPlanDto,
} from "./dto/create-client-plan.dto";
import { FindClientPlansQueryDto } from "./dto/find-client-plans-query.dto";

// Sem DELETE: a contratação é cancelada, e o histórico fica.
@ApiTags("Contratações de plano")
@ApiBearerAuth()
@Feature("contracts")
@Controller("client-plans")
export class ClientPlanController {
  constructor(private readonly clientPlanService: ClientPlanService) {}

  @Post()
  @ApiCreatedResponse({ type: ClientPlanResponseDto })
  create(
    @Body() dto: CreateClientPlanDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.clientPlanService.create(dto, currentUser.companyId);
  }

  @Get()
  @ApiOperation({
    summary: "Lista as contratações, da mais recente para a mais antiga",
    description:
      "Cada contratação traz o cliente, o plano e, em cada serviço, o serviço, " +
      "o profissional e os dias, mesmo que tenham sido excluídos ou inativados " +
      "depois. O filtro status usa o dia de hoje no fuso da empresa.",
  })
  @ApiOkResponse({ type: ClientPlanPageDto })
  findAll(
    @Query() query: FindClientPlansQueryDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.clientPlanService.findAll(query, currentUser.companyId);
  }

  @Get(":id")
  @ApiOkResponse({ type: ClientPlanResponseDto })
  findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.clientPlanService.findOne(id, currentUser.companyId);
  }

  // Troca de plano: a atual termina na véspera e a nova começa na data da
  // troca. É uma alteração da contratação (ação "Edita").
  @FeatureAction("edit")
  @Post(":id/change")
  @ApiOkResponse({ type: ClientPlanResponseDto })
  changePlan(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ChangeClientPlanDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.clientPlanService.changePlan(id, dto, currentUser.companyId);
  }

  // Cancela sem multa: encerra as agendas e, no mensal, as parcelas a vencer.
  @FeatureAction("remove")
  @Patch(":id/cancel")
  @ApiOkResponse({ type: ClientPlanResponseDto })
  cancel(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.clientPlanService.cancel(id, currentUser.companyId);
  }
}
