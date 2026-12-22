import { Module } from "@nestjs/common";
import { CompanyModule } from "../company/company.module";
import { PaymentMethodModule } from "../payment-method/payment-method.module";
import { PaymentModule } from "../payment/payment.module";
import { PeopleModule } from "../people/people.module";
import { ServiceModule } from "../service/service.module";
import { ClubLifecycleService } from "./club-lifecycle.service";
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
    ClubController,
    ClubSubscriptionController,
    ClubSettingsController,
  ],
  providers: [ClubService, ClubSubscriptionService, ClubLifecycleService],
})
export class ClubModule {}
