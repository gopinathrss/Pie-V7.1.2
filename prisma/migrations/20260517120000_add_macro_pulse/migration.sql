-- CreateTable
CREATE TABLE "MacroPulse" (
    "id" TEXT NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sp500Level" DOUBLE PRECISION,
    "sp500Change1d" DOUBLE PRECISION,
    "sp500Trend30d" TEXT,
    "stoxx50Level" DOUBLE PRECISION,
    "stoxx50Change1d" DOUBLE PRECISION,
    "sensexLevel" DOUBLE PRECISION,
    "sensexChange1d" DOUBLE PRECISION,
    "cnbRate" DOUBLE PRECISION,
    "fedRate" DOUBLE PRECISION,
    "ecbRate" DOUBLE PRECISION,
    "czechCpi" DOUBLE PRECISION,
    "czechCpiStale" BOOLEAN NOT NULL DEFAULT false,
    "usCpi" DOUBLE PRECISION,
    "usCpiStale" BOOLEAN NOT NULL DEFAULT false,
    "indiaCpi" DOUBLE PRECISION,
    "indiaCpiStale" BOOLEAN NOT NULL DEFAULT true,
    "czkEurTrend" TEXT,
    "eurInrTrend" TEXT,
    "czkEurToday" DOUBLE PRECISION,
    "eurInrToday" DOUBLE PRECISION,
    "geopoliticalRisk" TEXT,
    "riskKeywords" TEXT[],
    "fetchSuccess" BOOLEAN NOT NULL DEFAULT true,
    "fetchErrors" TEXT[],
    "dataQuality" INTEGER NOT NULL DEFAULT 100,

    CONSTRAINT "MacroPulse_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MacroPulse_fetchedAt_idx" ON "MacroPulse"("fetchedAt");
