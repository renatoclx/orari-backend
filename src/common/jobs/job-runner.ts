import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "../../prisma/prisma.service";

export const MAX_ATTEMPTS = 5;
// Espera antes da 2ª, 3ª, 4ª e 5ª tentativa (1, 5, 15 e 60 minutos).
export const RETRY_DELAYS_MS = [60_000, 300_000, 900_000, 3_600_000];
const BATCH_SIZE = 10;
// Tarefa RUNNING há mais que isso é de um processo que caiu (ou perdeu o
// resultado); ela é retomada em vez de ficar presa para sempre.
export const RUNNING_LEASE_MS = 10 * 60_000;

export interface JobHandler {
  type: string;
  handle(payload: Record<string, unknown>): Promise<void>;
}

interface DueJob {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  attempts: number;
  status: "PENDING" | "RUNNING";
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
    for (const job of jobs) {
      try {
        await this.execute(job, now);
      } catch (error) {
        // Uma tarefa com problema não pode deixar as outras do lote presas
        // em RUNNING; a dela é retomada quando a reserva vencer.
        this.logger.error(`Falha ao concluir a tarefa ${job.id}`, error);
      }
    }
    return jobs.length;
  }

  // SKIP LOCKED: duas instâncias da API nunca pegam a mesma tarefa. A reserva
  // (RUNNING) fica numa transação curta; o handler roda fora dela para não
  // segurar conexão nem trava durante um trabalho longo.
  private reserve(now: Date): Promise<DueJob[]> {
    return this.prisma.$transaction(async (tx) => {
      const leaseLimit = new Date(now.getTime() - RUNNING_LEASE_MS);
      const rows = await tx.$queryRaw<DueJob[]>`
        SELECT id, type, payload, attempts, status FROM background_jobs
        WHERE (status = 'PENDING' AND "runAt" <= ${now})
           OR (status = 'RUNNING' AND "updatedAt" < ${leaseLimit})
        ORDER BY "runAt"
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED`;
      const runnable: DueJob[] = [];
      for (const row of rows) {
        if (row.status === "PENDING") {
          runnable.push(row);
          continue;
        }
        // Retomada conta como uma tentativa, para uma tarefa que derruba o
        // processo sempre chegar a FAILED.
        const attempts = row.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) {
          await tx.backgroundJob.update({
            where: { id: row.id },
            data: { attempts, status: "FAILED", lastError: "Tempo esgotado" },
          });
          this.logGaveUp(row, attempts, "Tempo esgotado");
        } else {
          // updatedAt explícito: a reserva (lease) é medida por ele.
          await tx.backgroundJob.update({
            where: { id: row.id },
            data: { attempts, status: "RUNNING", updatedAt: now },
          });
          runnable.push({ ...row, attempts });
        }
      }
      const pendingIds = runnable
        .filter((r) => r.status === "PENDING")
        .map((r) => r.id);
      if (pendingIds.length > 0) {
        await tx.backgroundJob.updateMany({
          where: { id: { in: pendingIds } },
          // updatedAt explícito: o @updatedAt do Prisma no updateMany não é
          // garantia, e a reserva (lease) é medida por ele.
          data: { status: "RUNNING", updatedAt: now },
        });
      }
      return runnable;
    });
  }

  private async execute(job: DueJob, now: Date): Promise<void> {
    const handler = this.handlers.get(job.type);
    if (!handler) {
      // Tipo sem tratador é erro de deploy (handler não registrado), não da tarefa.
      this.logger.warn(`Tarefa ${job.type} (${job.id}) sem tratador`);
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
      const gaveUp = attempts >= MAX_ATTEMPTS;
      await this.prisma.backgroundJob.update({
        where: { id: job.id },
        data: gaveUp
          ? { attempts, status: "FAILED", lastError }
          : {
              attempts,
              status: "PENDING",
              runAt: new Date(now.getTime() + RETRY_DELAYS_MS[attempts - 1]),
              lastError,
            },
      });
      if (gaveUp) this.logGaveUp(job, attempts, lastError);
    }
  }

  // FAILED não tenta mais sozinho: o log é o alerta para alguém olhar.
  private logGaveUp(
    job: Pick<DueJob, "id" | "type">,
    attempts: number,
    lastError: string,
  ): void {
    this.logger.error(
      `Tarefa ${job.type} (${job.id}) desistiu após ${attempts} tentativas: ${lastError}`,
    );
  }
}
