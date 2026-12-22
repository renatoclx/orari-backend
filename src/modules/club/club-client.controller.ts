import { Controller, Get, Param, ParseUUIDPipe, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Feature } from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { PaginationQueryDto } from "../../common/dto/pagination-query.dto";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { ClubClientService } from "./club-client.service";

@ApiTags("Clube de Assinaturas")
@ApiBearerAuth()
@Feature("club")
@Roles(UserType.ADMIN)
@Controller("club-subscriptions/client/:clientId")
export class ClubClientController {
  constructor(private readonly clubClientService: ClubClientService) {}

  @Get()
  @ApiOperation({
    summary: "O clube do cliente: assinatura mais recente e frequência",
  })
  summary(
    @Param("clientId", ParseUUIDPipe) clientId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.clubClientService.summary(clientId, user.companyId);
  }

  @Get("visits")
  @ApiOperation({ summary: "Atendimentos do cliente pelo clube (paginado)" })
  visits(
    @Param("clientId", ParseUUIDPipe) clientId: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.clubClientService.visits(clientId, query, user.companyId);
  }

  @Get("payments")
  @ApiOperation({ summary: "Pagamentos do clube do cliente (paginado)" })
  payments(
    @Param("clientId", ParseUUIDPipe) clientId: string,
    @Query() query: PaginationQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.clubClientService.payments(clientId, query, user.companyId);
  }
}
