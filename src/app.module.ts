import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { AppController } from "./app.controller";
import { validateEnv } from "./config/env.validation";
import { AppService } from "./app.service";
import { AddressModule } from "./modules/address/address.module";
import { AnamnesisModule } from "./modules/anamnesis/anamnesis.module";
import { TermModule } from "./modules/term/term.module";
import { AppointmentModule } from "./modules/appointment/appointment.module";
import { AuditModule } from "./modules/audit/audit.module";
import { AuthModule } from "./modules/auth/auth.module";
import { BusinessHourModule } from "./modules/business-hour/business-hour.module";
import { ClassGroupModule } from "./modules/class-group/class-group.module";
import { ClubModule } from "./modules/club/club.module";
import { ClientPlanModule } from "./modules/client-plan/client-plan.module";
import { CityModule } from "./modules/city/city.module";
import { CompanyAccessModule } from "./modules/company-access/company-access.module";
import { PortalModule } from "./modules/portal/portal.module";
import { CompanyModule } from "./modules/company/company.module";
import { ContactModule } from "./modules/contact/contact.module";
import { NotificationModule } from "./modules/notification/notification.module";
import { PaymentModule } from "./modules/payment/payment.module";
import { PaymentMethodModule } from "./modules/payment-method/payment-method.module";
import { PeopleModule } from "./modules/people/people.module";
import { PlanModule } from "./modules/plan/plan.module";
import { RecurringAppointmentModule } from "./modules/recurring-appointment/recurring-appointment.module";
import { ServiceModule } from "./modules/service/service.module";
import { StateModule } from "./modules/state/state.module";
import { PrismaModule } from "./prisma/prisma.module";
import { JobsModule } from "./common/jobs/jobs.module";
import { ScheduleModule } from "@nestjs/schedule";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { AutoMessageModule } from "./modules/auto-message/auto-message.module";
import { MessageCampaignModule } from "./modules/message-campaign/message-campaign.module";
import { ClientPortfolioModule } from "./modules/client-portfolio/client-portfolio.module";
import { ReceivablesModule } from "./modules/receivables/receivables.module";
import { AppointmentReportModule } from "./modules/appointment-report/appointment-report.module";
import { RankingsModule } from "./modules/rankings/rankings.module";
import { FinancialReportModule } from "./modules/financial-report/financial-report.module";
import { CashFlowModule } from "./modules/cash-flow/cash-flow.module";
import { PackagesReportModule } from "./modules/packages-report/packages-report.module";
import { ClientsReportModule } from "./modules/clients-report/clients-report.module";
import { CommissionModule } from "./modules/commission/commission.module";
import { ExpenseCategoryModule } from "./modules/expense-category/expense-category.module";
import { ProductCategoryModule } from "./modules/product-category/product-category.module";
import { ProductModule } from "./modules/product/product.module";
import { StockModule } from "./modules/stock/stock.module";
import { ProductSaleModule } from "./modules/product-sale/product-sale.module";
import { PayableModule } from "./modules/payable/payable.module";
import { AgendaBlockModule } from "./modules/agenda-block/agenda-block.module";
import { OnboardingModule } from "./modules/onboarding/onboarding.module";
import { ProfessionalAppModule } from "./modules/professional-app/professional-app.module";
import { PlatformDashboardModule } from "./modules/platform-dashboard/platform-dashboard.module";
import { MailModule } from "./modules/mail/mail.module";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // A API não sobe com configuração ausente ou fraca (ver validateEnv).
      validate: validateEnv,
    }),
    PrismaModule,
    JobsModule,
    AuditModule,
    AnamnesisModule,
    TermModule,
    AuthModule,
    StateModule,
    CityModule,
    CompanyModule,
    CompanyAccessModule,
    PortalModule,
    AutoMessageModule,
    MessageCampaignModule,
    ClientPortfolioModule,
    ReceivablesModule,
    AppointmentReportModule,
    RankingsModule,
    FinancialReportModule,
    CashFlowModule,
    PackagesReportModule,
    ClientsReportModule,
    CommissionModule,
    ExpenseCategoryModule,
    ProductCategoryModule,
    ProductModule,
    StockModule,
    ProductSaleModule,
    PayableModule,
    AgendaBlockModule,
    ProfessionalAppModule,
    PlatformDashboardModule,
    MailModule,
    OnboardingModule,
    PeopleModule,
    ContactModule,
    AddressModule,
    ServiceModule,
    BusinessHourModule,
    ClassGroupModule,
    // forRoot(0) Inicializa o motor do agendamento uma vez na aplicação quando
    //houver um provider com @Cron()
    ScheduleModule.forRoot(),
    // Anúncios entre módulos (ex.: agendamento marcado → mensagem automática).
    EventEmitterModule.forRoot(),
    AppointmentModule,
    RecurringAppointmentModule,
    NotificationModule,
    PaymentMethodModule,
    PaymentModule,
    PlanModule,
    ClientPlanModule,
    ClubModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
