import { Module } from "@nestjs/common";
import { AppointmentModule } from "../appointment/appointment.module";
import { StorageModule } from "../../common/storage/storage.module";
import { CompanyModule } from "../company/company.module";
import { PeopleModule } from "../people/people.module";
import { AnamnesisAccessService } from "./anamnesis-access.service";
import { AnamnesisCryptoService } from "./anamnesis-crypto.service";
import { AnamnesisImageStorage } from "./anamnesis-image-storage.service";
import { AnamnesisImageController } from "./anamnesis-image.controller";
import { AnamnesisImageService } from "./anamnesis-image.service";
import { AnamnesisImageCleanupJob } from "./jobs/anamnesis-image-cleanup.job";
import { AnamnesisTemplateController } from "./anamnesis-template.controller";
import { AnamnesisTemplateService } from "./anamnesis-template.service";
import { AnamnesisController } from "./anamnesis.controller";
import { AnamnesisPdfService } from "./anamnesis-pdf.service";
import { AnamnesisService } from "./anamnesis.service";

@Module({
  imports: [AppointmentModule, CompanyModule, PeopleModule, StorageModule],
  // O de fotos vem antes: suas rotas ficam em anamnesis/images.
  controllers: [
    AnamnesisTemplateController,
    AnamnesisImageController,
    AnamnesisController,
  ],
  providers: [
    AnamnesisAccessService,
    AnamnesisCryptoService,
    AnamnesisImageCleanupJob,
    AnamnesisImageService,
    AnamnesisImageStorage,
    AnamnesisPdfService,
    AnamnesisService,
    AnamnesisTemplateService,
  ],
  // O criptógrafo é reaproveitado pelos termos (mesma chave e formato).
  exports: [AnamnesisAccessService, AnamnesisCryptoService],
})
export class AnamnesisModule {}
