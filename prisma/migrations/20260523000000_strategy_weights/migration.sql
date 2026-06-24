-- PIE V7 Layer 6: wisdom strategy performance weights on AppSettings
ALTER TABLE "AppSettings" ADD COLUMN IF NOT EXISTS "strategyWeights" JSONB NOT NULL DEFAULT '{}';
