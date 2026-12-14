import { Injectable } from "@nestjs/common";
import type { Prisma } from "../../../generated/prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import type { JobQueue } from "./job-queue";

@Injectable()
export class PostgresJobQueue implements JobQueue {
  constructor(private readonly prisma: PrismaService) {}

  async enqueue(
    type: string,
    payload: Record<string, unknown>,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const db = tx ?? this.prisma;
    await db.backgroundJob.create({
      data: {
        type,
        payload: payload as Prisma.InputJsonObject,
        status: "PENDING",
      },
    });
  }
}
