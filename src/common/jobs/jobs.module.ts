import { Global, Module } from "@nestjs/common";
import { JOB_QUEUE } from "./job-queue";
import { JobRunner } from "./job-runner";
import { PostgresJobQueue } from "./postgres-job-queue";

// Global: qualquer módulo injeta JOB_QUEUE ou registra um tratador no JobRunner.
@Global()
@Module({
  providers: [{ provide: JOB_QUEUE, useClass: PostgresJobQueue }, JobRunner],
  exports: [JOB_QUEUE, JobRunner],
})
export class JobsModule {}
