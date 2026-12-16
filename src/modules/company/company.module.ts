import { Module } from "@nestjs/common";
import { CityModule } from "../city/city.module";
import { StorageModule } from "../../common/storage/storage.module";
import { CompanyController } from "./company.controller";
import { CompanyService } from "./company.service";

@Module({
  imports: [StorageModule, CityModule],
  controllers: [CompanyController],
  providers: [CompanyService],
  exports: [CompanyService],
})
export class CompanyModule {}
