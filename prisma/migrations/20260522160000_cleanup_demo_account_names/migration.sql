-- Remove leftover demo suffixes from account names
UPDATE "Account"
SET "name" = TRIM(REPLACE(REPLACE("name", ' (demo)', ''), '(demo)', ''))
WHERE "name" LIKE '%(demo)%';
