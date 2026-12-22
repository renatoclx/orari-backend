import type { Prisma } from "../../../generated/prisma/client";
import { normalizeForSearch } from "../../common/text/normalize-for-search";

/**
 * Categoria ativa das contas que o próprio Orari lança. Se não existe, foi
 * renomeada ou inativada, é criada: a conta sempre tem para onde ir.
 */
export async function automaticCategoryId(
  tx: Prisma.TransactionClient,
  companyId: string,
  name: string,
): Promise<string> {
  const normalizedName = normalizeForSearch(name);
  const found = await tx.expenseCategory.findFirst({
    where: { companyId, normalizedName, deletedAt: null },
    select: { id: true },
  });
  if (found) return found.id;
  const created = await tx.expenseCategory.create({
    data: { companyId, name, normalizedName },
    select: { id: true },
  });
  return created.id;
}
