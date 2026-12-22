-- AlterTable
ALTER TABLE "club_subscriptions" ADD COLUMN     "anchorDate" DATE NOT NULL;

-- AlterTable
ALTER TABLE "club_terms" ADD COLUMN     "paymentId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "club_terms_paymentId_key" ON "club_terms"("paymentId");

-- AddForeignKey
ALTER TABLE "club_terms" ADD CONSTRAINT "club_terms_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

