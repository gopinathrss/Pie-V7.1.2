-- AlterTable
ALTER TABLE "FundIntelligenceCard" ADD COLUMN IF NOT EXISTS "correlationMap" JSONB;
ALTER TABLE "FundIntelligenceCard" ADD COLUMN IF NOT EXISTS "diversificationScore" INTEGER;
ALTER TABLE "FundIntelligenceCard" ADD COLUMN IF NOT EXISTS "concentrationDetail" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "DeploymentPlanRecord" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "inputJson" JSONB NOT NULL,
    "planJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "executedAt" TIMESTAMP(3),

    CONSTRAINT "DeploymentPlanRecord_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "DeploymentPlanRecord_createdAt_idx" ON "DeploymentPlanRecord"("createdAt");
