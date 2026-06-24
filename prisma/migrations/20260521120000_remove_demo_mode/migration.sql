-- AlterTable
ALTER TABLE "Settings" DROP COLUMN IF EXISTS "demoModeEnabled",
DROP COLUMN IF EXISTS "demoPersona";

-- AlterTable
ALTER TABLE "AppSettings" DROP COLUMN IF EXISTS "demoModeEnabled",
DROP COLUMN IF EXISTS "demoPersona";
