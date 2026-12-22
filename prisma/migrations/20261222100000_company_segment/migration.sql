-- CreateEnum
CREATE TYPE "CompanySegment" AS ENUM ('ESSENTIAL', 'BARBER', 'SALON', 'CLINICAL');

-- AlterTable: as empresas existentes começam no Clinical, que mantém o visual de hoje.
ALTER TABLE "companies" ADD COLUMN "segment" "CompanySegment" NOT NULL DEFAULT 'CLINICAL';

-- Quem já está no plano Essencial vai para o Essential. Quem é Plus fica no
-- Clinical até o SUPER_ADMIN escolher entre Barber e Salon. Acessos, limites,
-- preço e plano gravado não mudam aqui.
UPDATE "companies" SET "segment" = 'ESSENTIAL'
FROM "company_subscriptions"
WHERE "company_subscriptions"."companyId" = "companies"."id"
  AND "company_subscriptions"."plan" = 'ESSENTIAL';

-- Empresa nova precisa informar o segmento.
ALTER TABLE "companies" ALTER COLUMN "segment" DROP DEFAULT;
