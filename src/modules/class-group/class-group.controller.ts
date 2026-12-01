import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { ClassGroupService } from "./class-group.service";
import { ClassSessionService } from "./class-session.service";
import { CreateClassGroupDto } from "./dto/create-class-group.dto";
import { EnrollClassGroupParticipantDto } from "./dto/enroll-class-participant.dto";
import { FindClassGroupsQueryDto } from "./dto/find-class-groups-query.dto";
import { UpdateClassGroupDto } from "./dto/update-class-group.dto";

// Só o ADMIN gerencia turmas (ver docs/turmas.md). Sem DELETE: a turma é inativada por isActive.
@ApiTags("Turmas")
@ApiBearerAuth()
@Roles(UserType.ADMIN)
@Feature("class-groups")
@Controller("class-groups")
export class ClassGroupController {
  constructor(
    private readonly classGroupService: ClassGroupService,
    private readonly classSessionService: ClassSessionService,
  ) {}

  @Post()
  create(
    @Body() dto: CreateClassGroupDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.classGroupService.create(dto, currentUser.companyId);
  }

  @Get()
  findAll(
    @Query() query: FindClassGroupsQueryDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.classGroupService.findAll(query, currentUser.companyId);
  }

  @Get(":id")
  findOne(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.classGroupService.findOne(id, currentUser.companyId);
  }

  // Alunos fixos: recorrências e planos ativos encaixados na turma.
  @Get(":id/members")
  findMembers(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.classGroupService.findMembers(id, currentUser.companyId);
  }

  // Altera só nome, vagas e situação; serviço, profissional e dias não mudam.
  @Patch(":id")
  update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateClassGroupDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.classGroupService.update(id, dto, currentUser.companyId);
  }

  // Exclusão definitiva: só da turma inativa sem alunos nem sessões (409).
  @Delete(":id")
  @HttpCode(204)
  remove(
    @Param("id", ParseUUIDPipe) id: string,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.classGroupService.remove(id, currentUser.companyId);
  }

  // Encaixe avulso de um ou mais alunos, tudo ou nada: o horário escolhe a sessão
  // da turma (criada no primeiro encaixe). Devolve a sessão atualizada.
  // Encaixar alunos altera a turma; não é "criar" uma turma.
  @FeatureAction("edit")
  @Post(":id/participants")
  enroll(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: EnrollClassGroupParticipantDto,
    @CurrentUser() currentUser: AuthenticatedUser,
  ) {
    return this.classSessionService.enrollInClassGroup(
      id,
      dto,
      currentUser.companyId,
    );
  }
}
