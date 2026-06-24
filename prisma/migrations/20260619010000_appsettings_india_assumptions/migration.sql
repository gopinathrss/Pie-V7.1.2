-- PIE V7: India deployment illustrative returns + AI / property assumption knobs (additive).
ALTER TABLE "AppSettings" ADD COLUMN "retirementCorpusTargetCzk" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "AppSettings" ADD COLUMN "investableIncomeFractionFallback" DOUBLE PRECISION NOT NULL DEFAULT 0.30;
ALTER TABLE "AppSettings" ADD COLUMN "indiaNiftyExpectedReturnPct" DOUBLE PRECISION NOT NULL DEFAULT 13.0;
ALTER TABLE "AppSettings" ADD COLUMN "indiaRepatriateExpectedReturnPct" DOUBLE PRECISION NOT NULL DEFAULT 8.0;
