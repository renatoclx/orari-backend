import { Module } from "@nestjs/common";
import { TermTemplateController } from "./term-template.controller";
import { TermTemplateService } from "./term-template.service";

@Module({
  controllers: [TermTemplateController],
  providers: [TermTemplateService],
})
export class TermModule {}
