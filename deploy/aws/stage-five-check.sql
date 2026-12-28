-- Read-only: is any money kept in an approximate number column (double precision) off from a whole paisa?
-- These columns hold rupees to about 15 digits, so an amount saved in whole paise reads back exactly.
-- Rows that are off show where rounding is missing, and are what a move to an exact number type must settle first.
--   docker compose --env-file .env exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < stage-five-check.sql
\set ON_ERROR_STOP on
\pset footer off
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '60s';

\echo '1. Money the customer paid or owes: every row should be whole paise'
WITH money(place, amount) AS (
  SELECT 'CustomerPayment.amount', "amount" FROM "CustomerPayment"
  UNION ALL SELECT 'CustomerPayment.unappliedAmount', "unappliedAmount" FROM "CustomerPayment"
  UNION ALL SELECT 'CustomerAllocation.amount', "amount" FROM "CustomerAllocation"
  UNION ALL SELECT 'CustomerLedgerEntry.debit', "debit" FROM "CustomerLedgerEntry"
  UNION ALL SELECT 'CustomerLedgerEntry.credit', "credit" FROM "CustomerLedgerEntry"
  UNION ALL SELECT 'PaymentReceipt.amount', "amount" FROM "PaymentReceipt"
  UNION ALL SELECT 'CustomerCreditProfile.creditLimit', "creditLimit" FROM "CustomerCreditProfile"
  UNION ALL SELECT 'SalesOrderLine.taxableValue', "taxableValue" FROM "SalesOrderLine"
  UNION ALL SELECT 'SalesOrderLine.taxAmount', "taxAmount" FROM "SalesOrderLine"
  UNION ALL SELECT 'SalesOrderLine.lineTotal', "lineTotal" FROM "SalesOrderLine"
  UNION ALL SELECT 'QuoteLine.lineTotal', "lineTotal" FROM "QuoteLine"
)
SELECT place, count(*) AS rows, count(*) FILTER (WHERE amount::numeric <> round(amount::numeric, 2)) AS not_whole_paise,
       COALESCE(max(abs(amount::numeric - round(amount::numeric, 2))), 0) AS furthest_off,
       round(sum(amount::numeric) - sum(round(amount::numeric, 2)), 4) AS total_off
FROM money GROUP BY place ORDER BY place;

\echo '2. Customer balances: the total added up exactly, and as the app adds it'
SELECT round(sum("debit"::numeric) - sum("credit"::numeric), 2) AS exact, round((sum("debit") - sum("credit"))::numeric, 2) AS as_added FROM "CustomerLedgerEntry";
ROLLBACK;
