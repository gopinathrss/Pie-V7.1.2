-- Price refresh health tracking (BUILD H)
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "lastRefreshAttempt" TIMESTAMP(3);
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "lastRefreshSuccess" TIMESTAMP(3);
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "lastRefreshStatus" TEXT;
ALTER TABLE "InstrumentLibrary" ADD COLUMN IF NOT EXISTS "consecutiveFailures" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "AppSettings" ADD COLUMN IF NOT EXISTS "priceRefreshStatus" JSONB;
