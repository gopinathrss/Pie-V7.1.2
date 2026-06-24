-- PIE V7: library return provenance + fund card extended vol metrics
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "return1yrSource" TEXT NOT NULL DEFAULT 'SEEDED';
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "return1yrAsof" TIMESTAMP(3);
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "return3yrSource" TEXT NOT NULL DEFAULT 'SEEDED';
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "returnsComputedAt" TIMESTAMP(3);
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "scoreProvisional" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "FundIntelligenceCard" ADD COLUMN IF NOT EXISTS "volatility90d" DOUBLE PRECISION;
ALTER TABLE "FundIntelligenceCard" ADD COLUMN IF NOT EXISTS "volatility1yr" DOUBLE PRECISION;
ALTER TABLE "FundIntelligenceCard" ADD COLUMN IF NOT EXISTS "metricsComputedAt" TIMESTAMP(3);
