-- CreateEnum
CREATE TYPE "TermSignatureStyle" AS ENUM ('DRAWN', 'TYPED');

-- AlterTable
ALTER TABLE "people" ADD COLUMN     "signatureStyle" "TermSignatureStyle";

-- AlterTable
ALTER TABLE "term_signatures" ADD COLUMN     "style" "TermSignatureStyle" NOT NULL DEFAULT 'DRAWN';
