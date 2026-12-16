-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'TERM_TEMPLATE_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'TERM_TEMPLATE_UPDATED';

-- CreateTable
CREATE TABLE "term_templates" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "term_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "term_template_versions" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "body" JSONB NOT NULL,
    "fields" JSONB NOT NULL,
    "checkItems" JSONB NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "term_template_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "term_templates_normalizedName_idx" ON "term_templates" USING GIN ("normalizedName" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "term_templates_companyId_normalizedName_key" ON "term_templates"("companyId", "normalizedName");

-- CreateIndex
CREATE UNIQUE INDEX "term_template_versions_templateId_version_key" ON "term_template_versions"("templateId", "version");

-- AddForeignKey
ALTER TABLE "term_templates" ADD CONSTRAINT "term_templates_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_template_versions" ADD CONSTRAINT "term_template_versions_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "term_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_template_versions" ADD CONSTRAINT "term_template_versions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
