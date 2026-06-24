-- Plan row execution tracking (BUILD 6)
ALTER TABLE "AllocationPlanRow" ADD COLUMN IF NOT EXISTS "executedAmountCzk" DECIMAL(18, 2);
ALTER TABLE "AllocationPlanRow" ADD COLUMN IF NOT EXISTS "executionNote" TEXT;
ALTER TABLE "AllocationPlanRow" ADD COLUMN IF NOT EXISTS "skippedReason" TEXT;
