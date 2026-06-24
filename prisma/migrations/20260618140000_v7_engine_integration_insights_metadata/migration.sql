-- PIE V7 engine integration: persisted daily engine insights + library Yahoo metadata refresh
ALTER TABLE "AppSettings" ADD COLUMN "smartInsightsEnginePayload" JSONB;
ALTER TABLE "AppSettings" ADD COLUMN "smartInsightsEngineGeneratedAt" TIMESTAMP(3);

ALTER TABLE "InstrumentLibrary" ADD COLUMN "lastMetadataRefresh" TIMESTAMP(3);
