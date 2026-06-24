-- PIE V7 Layer 6: link outcomes to wisdom strategies and predicted return
ALTER TABLE "RecommendationOutcomeV7" ADD COLUMN IF NOT EXISTS "strategyId" TEXT;
ALTER TABLE "RecommendationOutcomeV7" ADD COLUMN IF NOT EXISTS "predictedReturn" DOUBLE PRECISION;

CREATE INDEX IF NOT EXISTS "RecommendationOutcomeV7_strategyId_idx" ON "RecommendationOutcomeV7"("strategyId");
