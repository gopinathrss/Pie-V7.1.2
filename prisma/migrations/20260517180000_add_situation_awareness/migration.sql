-- CreateTable
CREATE TABLE "SituationProfile" (
    "id" TEXT NOT NULL,
    "jobSearchActive" BOOLEAN NOT NULL DEFAULT false,
    "jobSearchMarkets" TEXT[],
    "expectedCurrencyShift" TEXT,
    "transitionRiskMonths" INTEGER NOT NULL DEFAULT 3,
    "liquidityReserveNeeded" DOUBLE PRECISION,
    "inrMonitorEnabled" BOOLEAN NOT NULL DEFAULT true,
    "inrAlertThresholdPct" DOUBLE PRECISION NOT NULL DEFAULT 3.0,
    "taxWindowAlertsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "taxWindowAlertDays" INTEGER NOT NULL DEFAULT 90,
    "lastEvaluatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SituationProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SituationAlert" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "actionable" TEXT,
    "data" JSONB,
    "dismissed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "SituationAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SituationAlert_dismissed_createdAt_idx" ON "SituationAlert"("dismissed", "createdAt");

-- CreateIndex
CREATE INDEX "SituationAlert_type_dismissed_idx" ON "SituationAlert"("type", "dismissed");
