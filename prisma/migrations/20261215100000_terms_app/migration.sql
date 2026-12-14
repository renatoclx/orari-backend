-- AlterEnum
ALTER TYPE "ClientMessageKind" ADD VALUE 'TERM';

-- AlterEnum
ALTER TYPE "NotificationCategory" ADD VALUE 'TERM';

-- AlterEnum
ALTER TYPE "TermSignMethod" ADD VALUE 'APP';

-- DropForeignKey
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_userId_fkey";

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "clientAccountId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "term_documents" ADD COLUMN     "revokedByClient" BOOLEAN NOT NULL DEFAULT false;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

