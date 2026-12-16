import { Module } from "@nestjs/common";
import { CommissionModule } from "../commission/commission.module";
import { CompanyAccessModule } from "../company-access/company-access.module";
import { CompanyModule } from "../company/company.module";
import { TermModule } from "../term/term.module";
import { ProfessionalAppController } from "./professional-app.controller";
import { ProfessionalAppService } from "./professional-app.service";
import { ProfessionalTermsController } from "./professional-terms.controller";
import { ProfessionalCommissionController } from "./professional-commission.controller";
import { ProfessionalCommissionService } from "./professional-commission.service";
import { ProfessionalClientsService } from "./professional-clients.service";
import { ProfessionalHomeService } from "./professional-home.service";
import { ProfessionalLinkService } from "./professional-link.service";

// Consultas do app do profissional (agenda, clientes, comissões e termos).
@Module({
  imports: [CompanyModule, CompanyAccessModule, CommissionModule, TermModule],
  controllers: [
    ProfessionalAppController,
    ProfessionalCommissionController,
    ProfessionalTermsController,
  ],
  providers: [
    ProfessionalAppService,
    ProfessionalClientsService,
    ProfessionalHomeService,
    ProfessionalCommissionService,
    ProfessionalLinkService,
  ],
})
export class ProfessionalAppModule {}
