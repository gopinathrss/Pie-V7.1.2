-- George availability must be user-confirmed before BUY recommendations (pre-transfer audit).
ALTER TABLE "InstrumentLibrary" ADD COLUMN "georgeVerifiedBy" TEXT;

UPDATE "InstrumentLibrary"
SET "availableInGeorge" = false,
    "georgeVerifiedBy" = 'UNVERIFIED'
WHERE "isin" <> 'IE00B3XXRP09';

UPDATE "InstrumentLibrary"
SET "availableInGeorge" = true,
    "georgeVerifiedBy" = 'USER_CONFIRMED'
WHERE "isin" = 'IE00B3XXRP09';
