-- AlterTable
ALTER TABLE "client_plans" ADD COLUMN     "replacedById" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "client_plans_replacedById_key" ON "client_plans"("replacedById");

-- AddForeignKey
ALTER TABLE "client_plans" ADD CONSTRAINT "client_plans_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "client_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

