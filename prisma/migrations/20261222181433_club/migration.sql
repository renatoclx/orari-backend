-- CreateEnum
CREATE TYPE "ClubBilling" AS ENUM ('MONTHLY', 'UPFRONT');

-- CreateEnum
CREATE TYPE "ClubBenefitPeriod" AS ENUM ('WEEK', 'MONTH');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "clubSubscriptionId" TEXT;

-- CreateTable
CREATE TABLE "clubs" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "description" TEXT,
    "weekDays" "WeekDay"[],
    "commissionPercent" DECIMAL(5,2) NOT NULL DEFAULT 100,
    "showInApp" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "clubs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_benefits" (
    "id" TEXT NOT NULL,
    "clubId" TEXT NOT NULL,
    "allServices" BOOLEAN NOT NULL DEFAULT false,
    "quantity" INTEGER,
    "period" "ClubBenefitPeriod" NOT NULL DEFAULT 'MONTH',
    "position" INTEGER NOT NULL,

    CONSTRAINT "club_benefits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_benefit_services" (
    "benefitId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,

    CONSTRAINT "club_benefit_services_pkey" PRIMARY KEY ("benefitId","serviceId")
);

-- CreateTable
CREATE TABLE "club_prices" (
    "id" TEXT NOT NULL,
    "clubId" TEXT NOT NULL,
    "billing" "ClubBilling" NOT NULL,
    "months" INTEGER NOT NULL,
    "monthlyPrice" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "club_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_subscriptions" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "endedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "refundAmount" DECIMAL(10,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "club_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_terms" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "clubId" TEXT NOT NULL,
    "validFrom" DATE NOT NULL,
    "billing" "ClubBilling" NOT NULL,
    "months" INTEGER NOT NULL,
    "monthlyPrice" DECIMAL(10,2) NOT NULL,
    "fullMonthlyPrice" DECIMAL(10,2),
    "weekDays" "WeekDay"[],
    "commissionPercent" DECIMAL(5,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "club_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_term_benefits" (
    "id" TEXT NOT NULL,
    "termId" TEXT NOT NULL,
    "allServices" BOOLEAN NOT NULL DEFAULT false,
    "quantity" INTEGER,
    "period" "ClubBenefitPeriod" NOT NULL DEFAULT 'MONTH',
    "position" INTEGER NOT NULL,

    CONSTRAINT "club_term_benefits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_term_benefit_services" (
    "benefitId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,

    CONSTRAINT "club_term_benefit_services_pkey" PRIMARY KEY ("benefitId","serviceId")
);

-- CreateTable
CREATE TABLE "club_cycles" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "termId" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "paymentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "club_cycles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_usages" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "benefitId" TEXT,
    "periodStart" DATE,
    "commissionPercent" DECIMAL(5,2) NOT NULL,
    "releasedById" TEXT,
    "returnedAt" TIMESTAMP(3),
    "returnedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "club_usages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "club_settings" (
    "companyId" TEXT NOT NULL,
    "toleranceDays" INTEGER NOT NULL DEFAULT 5,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "club_settings_pkey" PRIMARY KEY ("companyId")
);

-- CreateIndex
CREATE UNIQUE INDEX "clubs_companyId_name_key" ON "clubs"("companyId", "name");

-- CreateIndex
CREATE INDEX "club_benefits_clubId_idx" ON "club_benefits"("clubId");

-- CreateIndex
CREATE INDEX "club_benefit_services_serviceId_idx" ON "club_benefit_services"("serviceId");

-- CreateIndex
CREATE UNIQUE INDEX "club_prices_clubId_months_key" ON "club_prices"("clubId", "months");

-- CreateIndex
CREATE INDEX "club_subscriptions_companyId_endedAt_idx" ON "club_subscriptions"("companyId", "endedAt");

-- CreateIndex
CREATE INDEX "club_subscriptions_clientId_idx" ON "club_subscriptions"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "club_subscriptions_clientId_key" ON "club_subscriptions"("clientId") WHERE ("endedAt" IS NULL);

-- CreateIndex
CREATE INDEX "club_terms_clubId_idx" ON "club_terms"("clubId");

-- CreateIndex
CREATE UNIQUE INDEX "club_terms_subscriptionId_validFrom_key" ON "club_terms"("subscriptionId", "validFrom");

-- CreateIndex
CREATE INDEX "club_term_benefits_termId_idx" ON "club_term_benefits"("termId");

-- CreateIndex
CREATE INDEX "club_term_benefit_services_serviceId_idx" ON "club_term_benefit_services"("serviceId");

-- CreateIndex
CREATE INDEX "club_cycles_termId_idx" ON "club_cycles"("termId");

-- CreateIndex
CREATE INDEX "club_cycles_paymentId_idx" ON "club_cycles"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "club_cycles_subscriptionId_startDate_key" ON "club_cycles"("subscriptionId", "startDate");

-- CreateIndex
CREATE UNIQUE INDEX "club_usages_appointmentId_key" ON "club_usages"("appointmentId");

-- CreateIndex
CREATE INDEX "club_usages_subscriptionId_benefitId_periodStart_idx" ON "club_usages"("subscriptionId", "benefitId", "periodStart");

-- CreateIndex
CREATE INDEX "club_usages_benefitId_idx" ON "club_usages"("benefitId");

-- CreateIndex
CREATE INDEX "payments_clubSubscriptionId_idx" ON "payments"("clubSubscriptionId");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_clubSubscriptionId_fkey" FOREIGN KEY ("clubSubscriptionId") REFERENCES "club_subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_benefits" ADD CONSTRAINT "club_benefits_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_benefit_services" ADD CONSTRAINT "club_benefit_services_benefitId_fkey" FOREIGN KEY ("benefitId") REFERENCES "club_benefits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_benefit_services" ADD CONSTRAINT "club_benefit_services_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_prices" ADD CONSTRAINT "club_prices_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_subscriptions" ADD CONSTRAINT "club_subscriptions_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_subscriptions" ADD CONSTRAINT "club_subscriptions_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_subscriptions" ADD CONSTRAINT "club_subscriptions_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_terms" ADD CONSTRAINT "club_terms_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "club_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_terms" ADD CONSTRAINT "club_terms_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_term_benefits" ADD CONSTRAINT "club_term_benefits_termId_fkey" FOREIGN KEY ("termId") REFERENCES "club_terms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_term_benefit_services" ADD CONSTRAINT "club_term_benefit_services_benefitId_fkey" FOREIGN KEY ("benefitId") REFERENCES "club_term_benefits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_term_benefit_services" ADD CONSTRAINT "club_term_benefit_services_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_cycles" ADD CONSTRAINT "club_cycles_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "club_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_cycles" ADD CONSTRAINT "club_cycles_termId_fkey" FOREIGN KEY ("termId") REFERENCES "club_terms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_cycles" ADD CONSTRAINT "club_cycles_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_usages" ADD CONSTRAINT "club_usages_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "club_subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_usages" ADD CONSTRAINT "club_usages_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_usages" ADD CONSTRAINT "club_usages_benefitId_fkey" FOREIGN KEY ("benefitId") REFERENCES "club_term_benefits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_usages" ADD CONSTRAINT "club_usages_releasedById_fkey" FOREIGN KEY ("releasedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_usages" ADD CONSTRAINT "club_usages_returnedById_fkey" FOREIGN KEY ("returnedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "club_settings" ADD CONSTRAINT "club_settings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Travas que o Prisma não expressa: valores fora da regra não entram nem por
-- erro de código.
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_weekDays_check" CHECK (cardinality("weekDays") BETWEEN 1 AND 7);
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_commissionPercent_check" CHECK ("commissionPercent" BETWEEN 0 AND 100);
ALTER TABLE "club_benefits" ADD CONSTRAINT "club_benefits_quantity_check" CHECK ("quantity" BETWEEN 1 AND 99);
ALTER TABLE "club_prices" ADD CONSTRAINT "club_prices_monthlyPrice_check" CHECK ("monthlyPrice" > 0);
ALTER TABLE "club_prices" ADD CONSTRAINT "club_prices_months_check" CHECK (
  ("billing" = 'MONTHLY' AND "months" = 1) OR ("billing" = 'UPFRONT' AND "months" BETWEEN 2 AND 24)
);
ALTER TABLE "club_terms" ADD CONSTRAINT "club_terms_weekDays_check" CHECK (cardinality("weekDays") BETWEEN 1 AND 7);
ALTER TABLE "club_terms" ADD CONSTRAINT "club_terms_months_check" CHECK (
  ("billing" = 'MONTHLY' AND "months" = 1) OR ("billing" = 'UPFRONT' AND "months" BETWEEN 2 AND 24)
);
ALTER TABLE "club_term_benefits" ADD CONSTRAINT "club_term_benefits_quantity_check" CHECK ("quantity" BETWEEN 1 AND 99);
-- Todo uso sai de um benefício (com o período em que conta) ou foi liberado.
ALTER TABLE "club_usages" ADD CONSTRAINT "club_usages_origin_check" CHECK (
  ("benefitId" IS NOT NULL AND "periodStart" IS NOT NULL AND "releasedById" IS NULL) OR
  ("benefitId" IS NULL AND "periodStart" IS NULL)
);
ALTER TABLE "club_settings" ADD CONSTRAINT "club_settings_toleranceDays_check" CHECK ("toleranceDays" BETWEEN 0 AND 30);

-- Exceção à regra "funcionalidade nova nasce desmarcada": o Clube vem em todos
-- os segmentos. Só entra onde o que ele exige (clientes, serviços e
-- agendamentos) já está liberado; senão, a matriz ficaria inválida.
INSERT INTO "company_feature_access" ("id", "companyId", "feature", "canView", "canEdit", "canCreate", "canRemove")
SELECT gen_random_uuid()::text, "companyId", 'club', true, true, true, true
FROM "company_feature_access"
WHERE "feature" IN ('clients', 'services', 'appointments') AND "canView" = true
GROUP BY "companyId"
HAVING COUNT(*) = 3
ON CONFLICT ("companyId", "feature") DO NOTHING;
