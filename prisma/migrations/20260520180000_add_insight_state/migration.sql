-- AlterTable
ALTER TABLE "AppSettings" ADD COLUMN     "dismissedInsightIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "actedInsightIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
