-- AlterEnum
ALTER TYPE "AnamnesisQuestionType" ADD VALUE 'IMAGE';

-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'ANAMNESIS_IMAGE_REMOVED';

-- CreateTable
CREATE TABLE "anamnesis_images" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "uploadedByUserId" TEXT NOT NULL,
    "anamnesisId" TEXT,
    "entryId" TEXT,
    "size" INTEGER NOT NULL,
    "thumbSize" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attachedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    "removedByUserId" TEXT,
    "removedReason" TEXT,

    CONSTRAINT "anamnesis_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "anamnesis_images_companyId_clientId_idx" ON "anamnesis_images"("companyId", "clientId");

-- CreateIndex
CREATE INDEX "anamnesis_images_attachedAt_createdAt_idx" ON "anamnesis_images"("attachedAt", "createdAt");

-- AddForeignKey
ALTER TABLE "anamnesis_images" ADD CONSTRAINT "anamnesis_images_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anamnesis_images" ADD CONSTRAINT "anamnesis_images_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anamnesis_images" ADD CONSTRAINT "anamnesis_images_uploadedByUserId_fkey" FOREIGN KEY ("uploadedByUserId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anamnesis_images" ADD CONSTRAINT "anamnesis_images_removedByUserId_fkey" FOREIGN KEY ("removedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anamnesis_images" ADD CONSTRAINT "anamnesis_images_anamnesisId_fkey" FOREIGN KEY ("anamnesisId") REFERENCES "anamneses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anamnesis_images" ADD CONSTRAINT "anamnesis_images_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "anamnesis_entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

