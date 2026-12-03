import { Module } from "@nestjs/common";
import { CompanyModule } from "../company/company.module";
import { CashFlowController } from "./cash-flow.controller";
import { CashFlowService } from "./cash-flow.service";

// Financeiro → Fluxo de caixa.
@Module({
  imports: [CompanyModule],
  controllers: [CashFlowController],
  providers: [CashFlowService],
})
export class CashFlowModule {}
