import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import {
  Feature,
  FeatureAction,
} from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { ClubSubscriptionService } from "./club-subscription.service";
import { ClubService } from "./club.service";
import {
  CancelClubSubscriptionDto,
  ChangeClubSubscriptionDto,
  ClubSettingsDto,
  CreateClubSubscriptionDto,
  EligibleAppointmentsQueryDto,
} from "./dto/club-subscription.dto";
import { CreateClubDto } from "./dto/create-club.dto";
import {
  FindClubsQueryDto,
  FindClubSubscriptionsQueryDto,
} from "./dto/find-clubs-query.dto";
import { UpdateClubDto } from "./dto/update-club.dto";

// Sem DELETE: o clube é inativado por isActive (ver business-rules/clube.md).
@ApiTags("Clube de Assinaturas")
@ApiBearerAuth()
@Feature("club")
@Roles(UserType.ADMIN)
@Controller("clubs")
export class ClubController {
  constructor(private readonly clubService: ClubService) {}

  @Post()
  create(@Body() dto: CreateClubDto, @CurrentUser() user: AuthenticatedUser) {
    return this.clubService.create(dto, user.companyId);
  }

  @Get()
  findAll(
    @Query() query: FindClubsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.clubService.findAll(query, user.companyId);
  }

  @Get(":id")
  findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.clubService.findOne(id, user.companyId);
  }

  @Patch(":id")
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateClubDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.clubService.update(id, dto, user.companyId);
  }
}

// Sem DELETE: a assinatura é cancelada, e o histórico fica.
@ApiTags("Clube de Assinaturas")
@ApiBearerAuth()
@Feature("club")
@Roles(UserType.ADMIN)
@Controller("club-subscriptions")
export class ClubSubscriptionController {
  constructor(private readonly subscriptionService: ClubSubscriptionService) {}

  @Post()
  create(
    @Body() dto: CreateClubSubscriptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.create(dto, user.companyId);
  }

  @Get()
  findAll(
    @Query() query: FindClubSubscriptionsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.findAll(query, user.companyId);
  }

  @Get("eligible-appointments")
  eligibleAppointments(
    @Query() query: EligibleAppointmentsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.eligibleAppointments(query, user.companyId);
  }

  @Get(":id")
  findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.findOne(id, user.companyId);
  }

  // Só consulta: mostra o que a troca faria, sem gravar.
  @FeatureAction("edit")
  @HttpCode(200)
  @Post(":id/change-preview")
  previewChange(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ChangeClubSubscriptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.previewChange(id, dto, user.companyId);
  }

  @FeatureAction("edit")
  @HttpCode(200)
  @Post(":id/change")
  change(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: ChangeClubSubscriptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.change(id, dto, user.companyId);
  }

  /** Devolve o crédito de uma falta. */
  @FeatureAction("edit")
  @HttpCode(204)
  @Post("appointments/:appointmentId/return-credit")
  returnCredit(
    @Param("appointmentId", ParseUUIDPipe) appointmentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.returnCredit(
      appointmentId,
      user.companyId,
      user.id,
    );
  }

  @FeatureAction("remove")
  @Get(":id/cancel-preview")
  previewCancel(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.previewCancel(id, user.companyId);
  }

  @FeatureAction("remove")
  @HttpCode(200)
  @Post(":id/cancel")
  cancel(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CancelClubSubscriptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.subscriptionService.cancel(id, dto, user.companyId, user.id);
  }
}

@ApiTags("Clube de Assinaturas")
@ApiBearerAuth()
@Feature("club")
@Roles(UserType.ADMIN)
@Controller("club-settings")
export class ClubSettingsController {
  constructor(private readonly clubService: ClubService) {}

  @Get()
  find(@CurrentUser() user: AuthenticatedUser) {
    return this.clubService.settings(user.companyId);
  }

  @Put()
  save(@Body() dto: ClubSettingsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.clubService.saveSettings(dto, user.companyId);
  }
}
