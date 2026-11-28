-- One image per vendor: the business logo is also the account's profile photo.
-- Data-only and idempotent (re-running changes nothing). No schema change, no locks beyond
-- the rows updated.
--
-- 1. Vendors with a logo: the logo becomes the account photo (the logo is what customers
--    already see, so it wins when both exist and differ).
UPDATE "users" AS u
SET "avatar_url" = v."logo", "updated_at" = now()
FROM "vendors" AS v
WHERE v."user_id" = u."id"
  AND v."logo" IS NOT NULL
  AND u."avatar_url" IS DISTINCT FROM v."logo";
--> statement-breakpoint
-- 2. Vendors without a logo but with an account photo: the photo becomes the logo.
UPDATE "vendors" AS v
SET "logo" = u."avatar_url", "updated_at" = now()
FROM "users" AS u
WHERE v."user_id" = u."id"
  AND v."logo" IS NULL
  AND u."avatar_url" IS NOT NULL;
