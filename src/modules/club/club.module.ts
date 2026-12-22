import { Module } from "@nestjs/common";
import { CompanyModule } from "../company/company.module";
import { PaymentMethodModule } from "../payment-method/payment-method.module";
import { PaymentModule } from "../payment/payment.module";
import { PeopleModule } from "../people/people.module";
import { ServiceModule } from "../service/service.module";
import { ClubClientController } from "./club-client.controller";
import { ClubClientService } from "./club-client.service";
import { ClubLifecycleService } from "./club-lifecycle.service";
import { ClubOverviewController } from "./club-overview.controller";
import { ClubOverviewService } from "./club-overview.service";
import { ClubSubscriptionService } from "./club-subscription.service";
import { ClubUsageModule } from "./club-usage.module";
import {
  ClubController,
  ClubSettingsController,
  ClubSubscriptionController,
} from "./club.controller";
import { ClubService } from "./club.service";

@Module({
  imports: [
    ClubUsageModule,
    CompanyModule,
    PaymentMethodModule,
    PaymentModule,
    PeopleModule,
    ServiceModule,
  ],
  controllers: [
    ClubClientController,
    ClubController,
    ClubSubscriptionController,
    ClubSettingsController,
    ClubOverviewController,
  ],
  providers: [
    ClubOverviewService,
    ClubClientService,
    ClubService,
    ClubSubscriptionService,
    ClubLifecycleService,
  ],
})
export class ClubModule {}
