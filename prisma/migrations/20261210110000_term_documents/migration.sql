-- CreateEnum
CREATE TYPE "TermStatus" AS ENUM ('AWAITING_BOTH', 'AWAITING_PROFESSIONAL', 'AWAITING_CLIENT', 'SIGNED', 'REVOKED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TermSignerRole" AS ENUM ('PROFESSIONAL', 'CLIENT');

-- CreateEnum
CREATE TYPE "TermSignMethod" AS ENUM ('PANEL', 'IN_PERSON');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'TERM_SENT';
ALTER TYPE "AuditAction" ADD VALUE 'TERM_SIGNED';
ALTER TYPE "AuditAction" ADD VALUE 'TERM_CANCELLED';
ALTER TYPE "AuditAction" ADD VALUE 'TERM_REVOKED';
ALTER TYPE "AuditAction" ADD VALUE 'TERM_PDF_DOWNLOADED';

-- AlterTable
ALTER TABLE "people" ADD COLUMN     "signatureImage" TEXT;

-- CreateTable
CREATE TABLE "term_documents" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "professionalId" TEXT NOT NULL,
    "templateVersionId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "status" "TermStatus" NOT NULL DEFAULT 'AWAITING_BOTH',
    "title" TEXT NOT NULL,
    "subtitle" TEXT,
    "content" TEXT NOT NULL,
    "sentById" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "clientAttempts" INTEGER NOT NULL DEFAULT 0,
    "clientLockedUntil" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "cancelledById" TEXT,
    "cancelReason" TEXT,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "revokeReason" TEXT,
    "pdfSha256" TEXT,
    "pdfGeneratedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "term_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "term_signatures" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "role" "TermSignerRole" NOT NULL,
    "method" "TermSignMethod" NOT NULL,
    "image" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "userAgent" TEXT,
    "panelUserId" TEXT,
    "checkedItems" JSONB,

    CONSTRAINT "term_signatures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "term_documents_companyId_status_idx" ON "term_documents"("companyId", "status");

-- CreateIndex
CREATE INDEX "term_documents_clientId_idx" ON "term_documents"("clientId");

-- CreateIndex
CREATE INDEX "term_documents_batchId_idx" ON "term_documents"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "term_signatures_documentId_role_key" ON "term_signatures"("documentId", "role");

-- AddForeignKey
ALTER TABLE "term_documents" ADD CONSTRAINT "term_documents_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_documents" ADD CONSTRAINT "term_documents_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_documents" ADD CONSTRAINT "term_documents_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_documents" ADD CONSTRAINT "term_documents_templateVersionId_fkey" FOREIGN KEY ("templateVersionId") REFERENCES "term_template_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_documents" ADD CONSTRAINT "term_documents_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_documents" ADD CONSTRAINT "term_documents_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_documents" ADD CONSTRAINT "term_documents_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "term_signatures" ADD CONSTRAINT "term_signatures_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "term_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
