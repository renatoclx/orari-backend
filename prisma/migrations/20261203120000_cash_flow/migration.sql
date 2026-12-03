-- CreateTable
CREATE TABLE "cash_opening_balances" (
    "companyId" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "startDate" DATE NOT NULL,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "cash_opening_balances_pkey" PRIMARY KEY ("companyId")
);

-- AddForeignKey
ALTER TABLE "cash_opening_balances" ADD CONSTRAINT "cash_opening_balances_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_opening_balances" ADD CONSTRAINT "cash_opening_balances_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Liberação automática: quem vê Contas a pagar ganha o Fluxo de caixa
-- (Visualiza e Edita). Exceção à regra "funcionalidade nova nasce desmarcada":
-- o fluxo só faz sentido junto com Contas a pagar.
INSERT INTO "company_feature_access" ("id", "companyId", "feature", "canView", "canEdit", "canCreate", "canRemove")
SELECT gen_random_uuid()::text, "companyId", 'cash-flow', true, true, false, false
FROM "company_feature_access"
WHERE "feature" = 'payables' AND "canView" = true
ON CONFLICT ("companyId", "feature") DO NOTHING;
