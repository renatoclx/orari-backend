import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { AnamnesisImageService } from "../anamnesis-image.service";

// Foto enviada e nunca gravada numa ficha (formulário abandonado) vive 24 h.
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class AnamnesisImageCleanupJob {
  private readonly logger = new Logger(AnamnesisImageCleanupJob.name);

  constructor(private readonly images: AnamnesisImageService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async handle(): Promise<void> {
    try {
      const count = await this.images.purgePending(
        new Date(Date.now() - PENDING_TTL_MS),
      );
      if (count > 0) this.logger.log(`${count} foto(s) pendente(s) apagada(s)`);
    } catch (error) {
      // Tenta de novo na próxima hora; não derruba o processo.
      this.logger.error("Falha ao apagar fotos pendentes", error);
    }
  }
}
