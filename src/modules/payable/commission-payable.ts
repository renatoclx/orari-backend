import { PayableStatus } from "../../../generated/prisma/enums";
import type { Prisma } from "../../../generated/prisma/client";
import type { Decimal } from "../../../generated/prisma/internal/prismaNamespace";
import { automaticCategoryId } from "./automatic-category";

// A categoria das contas geradas pela comissão (semeada em toda empresa).
const COMMISSION_CATEGORY = "Comissões";

/**
 * Lança no Contas a pagar a saída de dinheiro da comissão (fechamento ou
 * adiantamento) como conta já paga, com o profissional como favorecido.
 * Roda dentro da transação de quem a gerou: ou as duas existem, ou nenhuma.
 */
export async function createCommissionPayable(
  tx: Prisma.TransactionClient,
  data: {
    companyId: string;
    professionalId: string;
    description: string;
    amount: Decimal | number;
    paidAt: Date;
    paymentMethodId: string;
    createdById: string;
    commissionClosingId?: string;
    commissionAdvanceId?: string;
  },
): Promise<void> {
  const { professionalId, paidAt, ...rest } = data;
  await tx.payable.create({
    data: {
      ...rest,
      payeeId: professionalId,
      categoryId: await automaticCategoryId(
        tx,
        data.companyId,
        COMMISSION_CATEGORY,
      ),
      dueDate: paidAt,
      paidAt,
      status: PayableStatus.PAID,
    },
  });
}
