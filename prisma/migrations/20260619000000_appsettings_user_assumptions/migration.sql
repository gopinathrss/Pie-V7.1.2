-- Plan assumption knobs (cost of inaction + emergency fund reference).
ALTER TABLE "AppSettings" ADD COLUMN "inactionIdleRatePct" DOUBLE PRECISION NOT NULL DEFAULT 3.0;
ALTER TABLE "AppSettings" ADD COLUMN "inactionMarketRatePct" DOUBLE PRECISION NOT NULL DEFAULT 10.0;
ALTER TABLE "AppSettings" ADD COLUMN "emergencyFundMonths" INTEGER NOT NULL DEFAULT 6;
