import { Module } from "@nestjs/common";
import { StorageModule } from "../../common/storage/storage.module";
import { AnamnesisModule } from "../anamnesis/anamnesis.module";
import { CompanyAccessModule } from "../company-access/company-access.module";
import { NotificationDispatcherModule } from "../notification/notification-dispatcher.module";
import { PeopleModule } from "../people/people.module";
import { ClientNotifierModule } from "../portal/client-notifier.module";
import { MySignatureController } from "./my-signature.controller";
import { ClientSignatureService } from "./client-signature.service";
import { MySignatureService } from "./my-signature.service";
import { TermAppService } from "./term-app.service";
import { TermClientAppService } from "./term-client-app.service";
import { TermController } from "./term.controller";
import { TermDocumentService } from "./term-document.service";
import { TermFileStorage } from "./term-file-storage";
import { TermNotifyService } from "./term-notify.service";
import { TermPdfService } from "./term-pdf.service";
import { TermSendService } from "./term-send.service";
import { TermSignService } from "./term-sign.service";
import { TermTemplateController } from "./term-template.controller";
import { TermTemplateService } from "./term-template.service";

@Module({
  // StorageModule: o PDF do termo lê a logo da empresa pelo LocalFileStorage.
  // Módulos estreitos de aviso (não o PortalModule/NotificationModule inteiros):
  // o PortalModule vai importar o TermModule e não pode haver ciclo.
  imports: [
    AnamnesisModule,
    ClientNotifierModule,
    CompanyAccessModule,
    NotificationDispatcherModule,
    PeopleModule,
    StorageModule,
  ],
  // MySignatureController antes de TermController: a rota fixa /terms/my-signature
  // precisa vencer a GET /terms/:id.
  controllers: [TermTemplateController, MySignatureController, TermController],
  providers: [
    TermTemplateService,
    TermSendService,
    TermSignService,
    TermDocumentService,
    MySignatureService,
    ClientSignatureService,
    TermFileStorage,
    TermPdfService,
    TermNotifyService,
    TermAppService,
    TermClientAppService,
  ],
  // Os apps (profissional, e depois cliente) leem e assinam por estes serviços.
  exports: [
    TermSignService,
    TermAppService,
    TermClientAppService,
    MySignatureService,
    ClientSignatureService,
  ],
})
export class TermModule {}
