-- 29 Nov 2026 release: stock reaching waiting orders, order changes, one-off items,
-- bill-to party, selection quote cover. Additive only: every new column has a default
-- or is nullable, so existing rows and existing code keep working unchanged.

-- Selection quotes (no prices): default page-1 photo when a quote has no cover of its own.
ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "selectionCoverImage" TEXT NOT NULL DEFAULT '/brand/showroom-front.jpg';

-- One-off items: came in once, will not be restocked.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "lifecycle" TEXT NOT NULL DEFAULT 'regular';
CREATE INDEX IF NOT EXISTS "Product_lifecycle_status_idx" ON "Product"("lifecycle", "status");

-- Reservations: a waiting quantity owed back to an order whose held stock was moved, and a trace of splits and moves.
ALTER TABLE "Reservation" ADD COLUMN IF NOT EXISTS "owed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Reservation" ADD COLUMN IF NOT EXISTS "metadata" JSONB NOT NULL DEFAULT '{}';

-- Bill-to party: saved billing names per customer, and a frozen copy on each document.
CREATE TABLE IF NOT EXISTS "CustomerBillingProfile" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "gstin" TEXT,
    "address" TEXT NOT NULL DEFAULT '',
    "city" TEXT NOT NULL DEFAULT '',
    "state" TEXT,
    "stateCode" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomerBillingProfile_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CustomerBillingProfile_customerId_idx" ON "CustomerBillingProfile"("customerId");
CREATE INDEX IF NOT EXISTS "CustomerBillingProfile_name_idx" ON "CustomerBillingProfile"("name");
CREATE INDEX IF NOT EXISTS "CustomerBillingProfile_gstin_idx" ON "CustomerBillingProfile"("gstin");
DO $$ BEGIN
  ALTER TABLE "CustomerBillingProfile" ADD CONSTRAINT "CustomerBillingProfile_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "billTo" JSONB;
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "billTo" JSONB;
ALTER TABLE "SalesInvoice" ADD COLUMN IF NOT EXISTS "billTo" JSONB;

-- Deliver complete only: part challans refused unless an owner overrides.
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "deliverComplete" BOOLEAN NOT NULL DEFAULT false;

-- Freeze who every invoice already issued was made out to, from the customer as they are
-- now. A later rename of the customer can then no longer change an issued invoice.
-- Safe to run again: only invoices with no copy yet are touched.
UPDATE "SalesInvoice" i
SET "billTo" = jsonb_build_object(
      'source', 'customer_at_migration',
      'name', c."name",
      'gstin', NULLIF(BTRIM(COALESCE(c."gstNo", '')), ''),
      'address', COALESCE(c."siteAddress", ''),
      'city', COALESCE(c."city", ''),
      'state', c."state",
      'contactName', c."name",
      'contactMobile', c."mobile"
    )
FROM "Customer" c
WHERE c."id" = i."customerId" AND i."billTo" IS NULL;
