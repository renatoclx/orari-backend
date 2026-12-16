import { Module } from "@nestjs/common";
import { SubscriptionModule } from "../subscription/subscription.module";
import { StorageModule } from "../../common/storage/storage.module";
import { AppointmentModule } from "../appointment/appointment.module";
import { CompanyAccessModule } from "../company-access/company-access.module";
import { PeopleModule } from "../people/people.module";
import { TermModule } from "../term/term.module";
import { MessageSenderService } from "./message-sender.service";
import {
  PortalAccessLinkController,
  PortalAccessUseController,
  PortalClientConfirmController,
} from "./portal-access.controller";
import { PortalAccountController } from "./portal-account.controller";
import { PortalAccessService } from "./portal-access.service";
import { PortalAppointmentController } from "./portal-appointment.controller";
import { PortalAppointmentService } from "./portal-appointment.service";
import { PortalAuthGuard } from "./portal-auth.guard";
import { PortalAuthService } from "./portal-auth.service";
import { PortalAvailabilityService } from "./portal-availability.service";
import { PortalCatalogController } from "./portal-catalog.controller";
import { PortalCatalogService } from "./portal-catalog.service";
import { PortalCompanyService } from "./portal-company.service";
import { PortalDirectoryController } from "./portal-directory.controller";
import { PortalDirectoryService } from "./portal-directory.service";
import { PortalPlaceService } from "./portal-place.service";
import { PortalProfileService } from "./portal-profile.service";
import { PortalPushController } from "./portal-push.controller";
import { PortalPushService } from "./portal-push.service";
import { ClientNotifierModule } from "./client-notifier.module";
import { PortalTermsController } from "./portal-terms.controller";
import { PortalSettingsController } from "./portal-settings.controller";
import { PortalSettingsService } from "./portal-settings.service";

@Module({
  imports: [
    PeopleModule,
    CompanyAccessModule,
    SubscriptionModule,
    AppointmentModule,
    StorageModule,
    ClientNotifierModule,
    TermModule,
  ],
  controllers: [
    PortalAccountController,
    PortalAppointmentController,
    PortalAccessLinkController,
    PortalAccessUseController,
    PortalClientConfirmController,
    PortalCatalogController,
    PortalDirectoryController,
    PortalSettingsController,
    PortalPushController,
    PortalTermsController,
  ],
  providers: [
    PortalAuthService,
    PortalAuthGuard,
    MessageSenderService,
    PortalCompanyService,
    PortalCatalogService,
    PortalAvailabilityService,
    PortalAppointmentService,
    PortalAccessService,
    PortalSettingsService,
    PortalPlaceService,
    PortalDirectoryService,
    PortalProfileService,
    PortalPushService,
  ],
  // Os avisos automáticos e as mensagens da clínica (módulo Mensagens) usam o
  // mesmo ponto de envio.
  exports: [ClientNotifierModule],
})
export class PortalModule {}
