import { Module } from "@nestjs/common";
import { StorageModule } from "../../common/storage/storage.module";
import { AnamnesisModule } from "../anamnesis/anamnesis.module";
import { CompanyAccessModule } from "../company-access/company-access.module";
import { PeopleModule } from "../people/people.module";
import { MySignatureController } from "./my-signature.controller";
import { MySignatureService } from "./my-signature.service";
import { TermController } from "./term.controller";
import { TermDocumentService } from "./term-document.service";
import { TermFileStorage } from "./term-file-storage";
import { TermPdfService } from "./term-pdf.service";
import { TermSendService } from "./term-send.service";
import { TermSignService } from "./term-sign.service";
import { TermTemplateController } from "./term-template.controller";
import { TermTemplateService } from "./term-template.service";

@Module({
  // StorageModule: o PDF do termo lê a logo da empresa pelo LocalFileStorage.
  imports: [AnamnesisModule, CompanyAccessModule, PeopleModule, StorageModule],
  // MySignatureController antes de TermController: a rota fixa /terms/my-signature
  // precisa vencer a GET /terms/:id.
  controllers: [TermTemplateController, MySignatureController, TermController],
  providers: [
    TermTemplateService,
    TermSendService,
    TermSignService,
    TermDocumentService,
    MySignatureService,
    TermFileStorage,
    TermPdfService,
  ],
  exports: [TermSignService],
})
export class TermModule {}
