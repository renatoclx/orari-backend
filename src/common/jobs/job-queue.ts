import type { Prisma } from "../../../generated/prisma/client";

export const JOB_QUEUE = Symbol("JOB_QUEUE");

// Os módulos dependem só desta interface; trocar o Postgres por outra fila
// (Redis, SQS) não exige mexer neles.
export interface JobQueue {
  // `tx` faz a tarefa nascer na mesma transação do dado que a originou.
  enqueue(
    type: string,
    payload: Record<string, unknown>,
    tx?: Prisma.TransactionClient,
  ): Promise<void>;
}
