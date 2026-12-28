-- Read-only: how many recent quotes the discount limit in Settings would have held, before it starts to work.
--   docker compose --env-file .env exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < stage-two-check.sql
\set ON_ERROR_STOP on
\pset footer off
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '60s';

\echo '1. Discount limit in Settings today (percent)'
SELECT "approvalDiscountThreshold" FROM "AppSetting" ORDER BY "updatedAt" DESC LIMIT 1;

\echo '2. Quotes of the last 90 days by total discount below MRP'
WITH totals AS (
  SELECT (approval->'pricing'->>'mrpValueInclusive')::numeric AS mrp,
         (approval->'pricing'->>'specialValueInclusive')::numeric - COALESCE((approval->'pricing'->>'quoteDiscountInclusive')::numeric, 0) AS paid
  FROM "Quote"
  WHERE "createdAt" > now() - interval '90 days' AND "supersededByQuoteId" IS NULL AND "pricingStatus" = 'complete'
), shares AS (SELECT GREATEST(0, (mrp - paid) * 100 / mrp) AS off FROM totals WHERE mrp > 0)
SELECT count(*) AS quotes,
       count(*) FILTER (WHERE off > 10) AS above_10, count(*) FILTER (WHERE off > 15) AS above_15, count(*) FILTER (WHERE off > 20) AS above_20,
       count(*) FILTER (WHERE off > 30) AS above_30, count(*) FILTER (WHERE off > 40) AS above_40, count(*) FILTER (WHERE off > 50) AS above_50,
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY off))::numeric, 1) AS half_are_below,
       round((percentile_cont(0.9) WITHIN GROUP (ORDER BY off))::numeric, 1) AS nine_in_ten_are_below
FROM shares;

\echo '3. Who holds rights that change with this release'
SELECT role, count(*) AS people, count(*) FILTER (WHERE "permissionOverrides"->>'pricing.manage' = 'true') AS given_price_right,
       count(*) FILTER (WHERE "permissionOverrides"->>'users.manage' = 'true') AS given_user_right
FROM "User" WHERE active GROUP BY role ORDER BY role;
ROLLBACK;
