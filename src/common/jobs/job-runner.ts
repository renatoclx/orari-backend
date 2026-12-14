import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "../../prisma/prisma.service";

export const MAX_ATTEMPTS = 5;
// Espera antes da 2ª, 3ª, 4ª e 5ª tentativa (1, 5, 15 e 60 minutos).
export const RETRY_DELAYS_MS = [60_000, 300_000, 900_000, 3_600_000];
const BATCH_SIZE = 10;

export interface JobHandler {
  type: string;
  handle(payload: Record<string, unknown>): Promise<void>;
}

interface DueJob {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
}

@Injectable()
export class JobRunner {
  private readonly logger = new Logger(JobRunner.name);
  private readonly handlers = new Map<string, JobHandler>();

  constructor(private readonly prisma: PrismaService) {}

  register(handler: JobHandler): void {
    this.handlers.set(handler.type, handler);
  }

  @Cron(CronExpression.EVERY_10_SECONDS)
  async handleCron(): Promise<void> {
    try {
      await this.runDue();
    } catch (error) {
      // Tenta de novo no próximo ciclo; não derruba o processo.
      this.logger.error("Falha ao executar tarefas em segundo plano", error);
    }
  }

  async runDue(now: Date = new Date()): Promise<number> {
    const jobs = await this.reserve(now);
    for (const job of jobs) await this.execute(job, now);
    return jobs.length;
  }

  // SKIP LOCKED: duas instâncias da API nunca pegam a mesma tarefa. A reserva
  // (RUNNING) fica numa transação curta; o handler roda fora dela para não
  // segurar conexão nem trava durante um trabalho longo.
  private reserve(now: Date): Promise<DueJob[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<DueJob[]>`
        SELECT id, type, payload, attempts FROM background_jobs
        WHERE status = 'PENDING' AND "runAt" <= ${now}
        ORDER BY "runAt"
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`;
      if (rows.length > 0) {
        await tx.backgroundJob.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { status: "RUNNING" },
        });
      }
      return rows;
    });
  }

  private async execute(job: DueJob, now: Date): Promise<void> {
    const handler = this.handlers.get(job.type);
    if (!handler) {
      await this.prisma.backgroundJob.update({
        where: { id: job.id },
        data: { status: "FAILED", lastError: `Sem tratador para ${job.type}` },
      });
      return;
    }
    try {
      await handler.handle(job.payload);
      await this.prisma.backgroundJob.update({
        where: { id: job.id },
        data: { status: "DONE" },
      });
    } catch (error) {
      const attempts = job.attempts + 1;
      const lastError = error instanceof Error ? error.message : String(error);
      this.logger.error(`Tarefa ${job.type} (${job.id}) falhou`, error);
      await this.prisma.backgroundJob.update({
        where: { id: job.id },
        data:
          attempts >= MAX_ATTEMPTS
            ? { attempts, status: "FAILED", lastError }
            : {
                attempts,
                status: "PENDING",
                runAt: new Date(now.getTime() + RETRY_DELAYS_MS[attempts - 1]),
                lastError,
              },
      });
    }
  }
}
