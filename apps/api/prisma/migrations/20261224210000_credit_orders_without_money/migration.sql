-- 24 Dec 2026: a credit order is a tag and a dispatch job. What is owed or paid on it is kept outside this
-- system unless this is turned on in Settings. New column with a default; no order or payment changes.
ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "trackCreditMoney" BOOLEAN NOT NULL DEFAULT false;
