import { Body, Controller, Get, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { UserType } from "../../../generated/prisma/enums";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import {
  Feature,
  FeatureAction,
} from "../../common/decorators/feature.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import type { AuthenticatedUser } from "../../common/interfaces/authenticated-user.interface";
import { CashFlowService } from "./cash-flow.service";
import { CashFlowQueryDto } from "./dto/cash-flow-query.dto";
import { OpeningBalanceDto } from "./dto/opening-balance.dto";

// Financeiro → Fluxo de caixa: o que entrou e saiu, pago e previsto, com o
// saldo. Restrito à empresa do usuário. Só o ADMIN.
@ApiTags("Fluxo de caixa")
@ApiBearerAuth()
@Roles(UserType.ADMIN)
@Feature("cash-flow")
@Controller("cash-flow")
export class CashFlowController {
  constructor(private readonly cashFlowService: CashFlowService) {}

  @Get()
  @ApiOperation({
    summary: "Fluxo de caixa por dia ou por mês",
    description:
      "`view` day (os dias do `month`) ou month (os 12 meses até o `month`); `month` AAAA-MM no fuso da empresa (padrão: o atual). Entradas: pagamentos PAID não excluídos pela data do pagamento, por origem (atendimentos, pacotes, produtos). Saídas: contas PAID pela data do pagamento, por categoria. Previsto: PENDING com vencimento de hoje em diante, pelo vencimento. Saldo (`openingBalance`/`closingBalance`) a partir do saldo inicial (nulo antes da data dele ou sem ele). `pending`: a receber atrasado, a receber sem vencimento e a pagar atrasado, de qualquer data. Valores em texto com duas casas.",
  })
  report(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Query() query: CashFlowQueryDto,
  ) {
    return this.cashFlowService.report(query, currentUser.companyId);
  }

  @Put("opening-balance")
  @FeatureAction("edit")
  @ApiOperation({
    summary: "Informar ou alterar o saldo inicial",
    description:
      "Valor (pode ser negativo) e a data em que ele vale (o dinheiro no começo desse dia). Data no futuro: 400. Substitui o anterior; os saldos são recalculados.",
  })
  saveOpening(
    @CurrentUser() currentUser: AuthenticatedUser,
    @Body() dto: OpeningBalanceDto,
  ) {
    return this.cashFlowService.saveOpening(
      dto,
      currentUser.companyId,
      currentUser.id,
    );
  }
}
