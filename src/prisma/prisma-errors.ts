import { Prisma } from "../../generated/prisma/client";

// P2025: o registro procurado pela operação não existe (ou deixou de bater com o filtro).
export function isRecordNotFound(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2025"
  );
}

// P2003: a operação quebraria uma chave estrangeira (ex.: excluir um registro
// que outro ainda referencia).
export function isForeignKeyViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2003"
  );
}

export function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  );
}
