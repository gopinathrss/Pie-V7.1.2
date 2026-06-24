-- CreateTable
CREATE TABLE "RecommendationOutcomeV7" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "monthYear" TEXT NOT NULL,
    "isin" TEXT,
    "fundName" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "amountCzk" DOUBLE PRECISION NOT NULL,
    "aiRationale" TEXT,
    "confidenceScore" INTEGER,
    "trustScore" INTEGER,
    "evaluatedAt" TIMESTAMP(3),
    "navAtRecommendation" DOUBLE PRECISION,
    "navAt30Days" DOUBLE PRECISION,
    "actualReturn30d" DOUBLE PRECISION,
    "benchmarkReturn30d" DOUBLE PRECISION,
    "outcomeScore" INTEGER,
    "outcomeLabel" TEXT,
    "outcomeReason" TEXT,
    "confidenceAccurate" BOOLEAN,
    "confidenceError" DOUBLE PRECISION,
    "macroCallCorrect" BOOLEAN,
    "macroNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RecommendationOutcomeV7_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningInsight" (
    "id" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "totalRecommendations" INTEGER NOT NULL DEFAULT 0,
    "evaluatedCount" INTEGER NOT NULL DEFAULT 0,
    "excellentCount" INTEGER NOT NULL DEFAULT 0,
    "goodCount" INTEGER NOT NULL DEFAULT 0,
    "neutralCount" INTEGER NOT NULL DEFAULT 0,
    "poorCount" INTEGER NOT NULL DEFAULT 0,
    "badCount" INTEGER NOT NULL DEFAULT 0,
    "equityAccuracyPct" DOUBLE PRECISION,
    "bondAccuracyPct" DOUBLE PRECISION,
    "timingAccuracyPct" DOUBLE PRECISION,
    "avgConfidenceScore" DOUBLE PRECISION,
    "avgActualOutcome" DOUBLE PRECISION,
    "calibrationError" DOUBLE PRECISION,
    "macroCallAccuracyPct" DOUBLE PRECISION,
    "lessons" TEXT[],
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LearningInsight_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RecommendationOutcomeV7_planId_idx" ON "RecommendationOutcomeV7"("planId");

-- CreateIndex
CREATE INDEX "RecommendationOutcomeV7_monthYear_idx" ON "RecommendationOutcomeV7"("monthYear");

-- CreateIndex
CREATE INDEX "RecommendationOutcomeV7_evaluatedAt_idx" ON "RecommendationOutcomeV7"("evaluatedAt");

-- CreateIndex
CREATE INDEX "RecommendationOutcomeV7_createdAt_idx" ON "RecommendationOutcomeV7"("createdAt");

-- CreateIndex
CREATE INDEX "LearningInsight_generatedAt_idx" ON "LearningInsight"("generatedAt");
