import { EventEmitterModule } from "@nestjs/event-emitter";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { JOB_QUEUE } from "../../common/jobs/job-queue";
import { JobsModule } from "../../common/jobs/jobs.module";
import { PrismaModule } from "../../prisma/prisma.module";
import { PrismaService } from "../../prisma/prisma.service";
import { AuditModule } from "../audit/audit.module";
import { TermModule } from "./term.module";
import { TermPdfService } from "./term-pdf.service";

// Os specs dos services mockam as dependências e não pegam um import esquecido
// no módulo (já derrubou o boot). Aqui o grafo real do TermModule é montado.
describe("TermModule", () => {
  const build = () =>
    Test.createTestingModule({
      imports: [
        // Globais de que o módulo depende sem importar (Config, Prisma, Audit, eventos e fila de tarefas).
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              ANAMNESIS_ENCRYPTION_KEY:
                "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
            }),
          ],
        }),
        EventEmitterModule.forRoot(),
        JobsModule,
        PrismaModule,
        AuditModule,
        TermModule,
      ],
    })
      // Só a infraestrutura que pede banco de verdade é trocada por stub.
      .overrideProvider(PrismaService)
      .useValue({})
      .overrideProvider(JOB_QUEUE)
      .useValue({});

  it("compila com as dependências reais e resolve o serviço de PDF", async () => {
    const module = await build().compile();
    expect(module.get(TermPdfService)).toBeInstanceOf(TermPdfService);
    await module.close();
  });
});
