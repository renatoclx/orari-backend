import type { Prisma } from "../../../generated/prisma/client";
import { PayableStatus } from "../../../generated/prisma/enums";
import type { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import { automaticCategoryId } from "./automatic-category";

const REFUND_CATEGORY = "Devoluções";

/**
 * Lança a devolução do clube no Contas a pagar, já paga: o dinheiro saiu na
 * hora do cancelamento. Roda na transação do cancelamento.
 */
export async function createClubRefundPayable(
  tx: Prisma.TransactionClient,
  data: {
    companyId: string;
    description: string;
    amount: Decimal;
    paidAt: Date;
    paymentMethodId: string;
    createdById: string;
  },
): Promise<void> {
  await tx.payable.create({
    data: {
      ...data,
      categoryId: await automaticCategoryId(
        tx,
        data.companyId,
        REFUND_CATEGORY,
      ),
      dueDate: data.paidAt,
      status: PayableStatus.PAID,
    },
  });
}
