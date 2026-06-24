-- CreateTable
CREATE TABLE "FundIntelligenceCard" (
    "id" TEXT NOT NULL,
    "isin" TEXT NOT NULL,
    "fundName" TEXT NOT NULL,
    "assetClass" TEXT,
    "geographyPrimary" TEXT,
    "geographyBreakdown" JSONB,
    "sectorBreakdown" JSONB,
    "currencyExposure" TEXT,
    "topHoldings" JSONB,
    "cagr1yr" DOUBLE PRECISION,
    "cagr3yr" DOUBLE PRECISION,
    "cagr5yr" DOUBLE PRECISION,
    "maxDrawdownPct" DOUBLE PRECISION,
    "drawdownRecoveryDays" INTEGER,
    "sharpeRatio" DOUBLE PRECISION,
    "terPct" DOUBLE PRECISION,
    "fundSizeM" DOUBLE PRECISION,
    "volatility30d" DOUBLE PRECISION,
    "beta" DOUBLE PRECISION,
    "concentrationRisk" TEXT,
    "correlationWithPortfolio" DOUBLE PRECISION,
    "overlapRisk" TEXT,
    "overlapDetails" TEXT,
    "aiSummary" TEXT,
    "aiSummaryGeneratedAt" TIMESTAMP(3),
    "dataSource" TEXT[],
    "dataQuality" INTEGER NOT NULL DEFAULT 100,
    "lastRefreshedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FundIntelligenceCard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FundIntelligenceCard_isin_key" ON "FundIntelligenceCard"("isin");
