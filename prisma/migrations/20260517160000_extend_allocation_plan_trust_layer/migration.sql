-- AlterTable
ALTER TABLE "AllocationPlan" ADD COLUMN     "macroPulseId" TEXT,
ADD COLUMN     "macroSummary" TEXT,
ADD COLUMN     "overallRationale" TEXT,
ADD COLUMN     "overallConfidence" INTEGER,
ADD COLUMN     "confidenceReason" TEXT,
ADD COLUMN     "planWarnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "trustScore" INTEGER;

-- CreateIndex
CREATE INDEX "AllocationPlan_macroPulseId_idx" ON "AllocationPlan"("macroPulseId");

-- AddForeignKey
ALTER TABLE "AllocationPlan" ADD CONSTRAINT "AllocationPlan_macroPulseId_fkey" FOREIGN KEY ("macroPulseId") REFERENCES "MacroPulse"("id") ON DELETE SET NULL ON UPDATE CASCADE;
