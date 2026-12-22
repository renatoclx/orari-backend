import { Module } from "@nestjs/common";
import { ClubUsageService } from "./club-usage.service";

// Módulo estreito dos créditos: a agenda importa este, sem puxar o ClubModule
// (que depende dos pagamentos, que dependem da agenda).
@Module({
  providers: [ClubUsageService],
  exports: [ClubUsageService],
})
export class ClubUsageModule {}
