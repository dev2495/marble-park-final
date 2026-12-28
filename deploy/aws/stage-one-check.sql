-- Read-only look at live stock data before and after the December 2026 stock fixes.
-- It changes nothing: the whole file runs inside a READ ONLY transaction.
--   docker compose --env-file .env exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < stage-one-check.sql
\set ON_ERROR_STOP on
\pset footer off
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '60s';

\echo '1. Tiles whose selling unit and purchase unit differ'
SELECT p.sku, p.name, p.unit AS selling_unit, p."purchaseUom" AS purchase_unit, p."piecesPerPack" AS pieces_per_box,
       COALESCE(b."onHand", 0) AS on_hand, COALESCE(b.reserved, 0) AS reserved,
       (SELECT count(*) FROM "SalesOrderLine" l WHERE l."productId" = p.id) AS order_lines
FROM "Product" p
LEFT JOIN "InventoryBalance" b ON b."productId" = p.id
WHERE lower(trim(p.category)) = 'tiles' AND upper(trim(p.unit)) <> upper(trim(p."purchaseUom"))
ORDER BY order_lines DESC, on_hand DESC, p.sku;

\echo '2. Order lines for tiles whose unit is not the unit of the item today'
SELECT o."orderNumber", o.status, p.sku, l.unit AS order_unit, p.unit AS item_unit, l."orderedQuantity", l."reservedQuantity", l."dispatchedQuantity"
FROM "SalesOrderLine" l
JOIN "Product" p ON p.id = l."productId"
JOIN "SalesOrder" o ON o.id = l."salesOrderId"
WHERE lower(trim(p.category)) = 'tiles' AND upper(trim(l.unit)) <> upper(trim(p.unit))
ORDER BY o."createdAt" DESC;

\echo '3. Items whose totals do not add up (on hand = available + reserved + damaged + hold)'
SELECT p.sku, p.name, b."onHand", b.available, b.reserved, b.damaged, b.hold
FROM "InventoryBalance" b JOIN "Product" p ON p.id = b."productId"
WHERE b."onHand" <> b.available + b.reserved + b.damaged + b.hold
   OR LEAST(b."onHand", b.available, b.reserved, b.damaged, b.hold) < 0
ORDER BY p.sku;

\echo '4. Size of the data'
SELECT (SELECT count(*) FROM "Product") AS products, (SELECT count(*) FROM "InventoryBalance") AS stock_rows,
       (SELECT count(*) FROM "SalesOrder") AS orders, pg_size_pretty(pg_database_size(current_database())) AS database_size;
ROLLBACK;
