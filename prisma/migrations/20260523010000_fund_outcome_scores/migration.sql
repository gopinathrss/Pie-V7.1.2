-- PIE V7 Layer 6: fund track record from recommendation outcomes
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "outcomeScore" DOUBLE PRECISION;
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "outcomeCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "outcomeUpdatedAt" TIMESTAMP(3);
