-- 23 Dec 2026, release 2: transport, granite and stone, supplier returns, counter sale.
-- New tables, and new columns that are nullable or have a default. The selling quantities of quote,
-- order and invoice lines widen from whole numbers to decimals for stone; every stored value stays
-- exactly what it was. Stock tables stay whole numbers (stone counts hundredths of a sq ft there).

ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "ewayReminderValue" INTEGER NOT NULL DEFAULT 50000;

ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "stoneWastageLimit" DOUBLE PRECISION NOT NULL DEFAULT 5;

ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "counterCustomerId" TEXT;

ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "isWalkIn" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "weightKg" DECIMAL(10,3);

ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "stoneType" TEXT;

ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "thicknessMm" DOUBLE PRECISION;

ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "freightUnitCost" DECIMAL(18,6) NOT NULL DEFAULT 0;

ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "slabs" JSONB;

ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT 'order';

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "stopOrder" INTEGER;

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "lrNumber" TEXT;

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "ewayBillNumber" TEXT;

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "ewayBillDate" TIMESTAMP(3);

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "ewayValidTill" TIMESTAMP(3);

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "weightKg" DECIMAL(12,2);

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "weightEstimated" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "freightShare" DECIMAL(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "otherCost" DECIMAL(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "otherCostReason" TEXT;

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "freightTerms" TEXT NOT NULL DEFAULT 'we_pay';

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "transporterId" TEXT;

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "vehicleId" TEXT;

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "rateSnapshot" JSONB;

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "weightKg" DECIMAL(12,2);

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "weightEstimated" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "returnedAt" TIMESTAMP(3);

ALTER TABLE "DispatchLoad" ADD COLUMN IF NOT EXISTS "returnedBy" TEXT;

ALTER TABLE "GoodsReceiptNote" ADD COLUMN IF NOT EXISTS "freightTerms" TEXT NOT NULL DEFAULT 'supplier_pays';

ALTER TABLE "GoodsReceiptNote" ADD COLUMN IF NOT EXISTS "freightCost" DECIMAL(18,2) NOT NULL DEFAULT 0;

ALTER TABLE "GoodsReceiptNote" ADD COLUMN IF NOT EXISTS "transporterId" TEXT;

ALTER TABLE "GoodsReceiptNote" ADD COLUMN IF NOT EXISTS "lrNumber" TEXT;

ALTER TABLE "GoodsReceiptNote" ADD COLUMN IF NOT EXISTS "vehicleNumber" TEXT;

ALTER TABLE "QuoteLine"
  ALTER COLUMN "quantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "orderedQuantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "cancelledQuantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "closedQuantity" SET DATA TYPE DOUBLE PRECISION;

ALTER TABLE "SalesOrderLine"
  ALTER COLUMN "orderedQuantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "reservedQuantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "backorderedQuantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "allocatedQuantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "dispatchedQuantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "deliveredQuantity" SET DATA TYPE DOUBLE PRECISION,
  ALTER COLUMN "returnedQuantity" SET DATA TYPE DOUBLE PRECISION;

ALTER TABLE "SalesInvoiceLine"
  ALTER COLUMN "quantity" SET DATA TYPE DOUBLE PRECISION;

CREATE TABLE IF NOT EXISTS "Transporter" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "contactPerson" TEXT,
    "city" TEXT,
    "gstNo" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Transporter_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Vehicle" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "displayNumber" TEXT NOT NULL,
    "own" BOOLEAN NOT NULL DEFAULT false,
    "transporterId" TEXT,
    "vehicleType" TEXT NOT NULL DEFAULT 'Tempo',
    "capacityKg" INTEGER,
    "driverName" TEXT,
    "driverPhone" TEXT,
    "insuranceTill" TIMESTAMP(3),
    "fitnessTill" TIMESTAMP(3),
    "permitTill" TIMESTAMP(3),
    "pollutionTill" TIMESTAMP(3),
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Vehicle_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "FreightRate" (
    "id" TEXT NOT NULL,
    "transporterId" TEXT,
    "area" TEXT,
    "vehicleType" TEXT,
    "basis" TEXT NOT NULL DEFAULT 'trip',
    "amount" DECIMAL(18,2) NOT NULL,
    "minimum" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FreightRate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "FreightPayment" (
    "id" TEXT NOT NULL,
    "paymentNumber" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "transporterId" TEXT,
    "paidTo" TEXT NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "paymentMode" TEXT NOT NULL,
    "reference" TEXT,
    "billNumber" TEXT,
    "amount" DECIMAL(18,2) NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'paid',
    "cancelReason" TEXT,
    "cancelledBy" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FreightPayment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "FreightPaymentLine" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "forType" TEXT NOT NULL,
    "forId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "FreightPaymentLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SupplierReturn" (
    "id" TEXT NOT NULL,
    "returnNumber" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "vendorId" TEXT,
    "vendorName" TEXT NOT NULL,
    "goodsReceiptId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'set_aside',
    "wants" TEXT NOT NULL DEFAULT 'replacement',
    "reason" TEXT NOT NULL,
    "outcome" TEXT,
    "expectedAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "settledAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "supplierNote" TEXT,
    "sentAt" TIMESTAMP(3),
    "sentBy" TEXT,
    "vehicleNumber" TEXT,
    "lrNumber" TEXT,
    "settledAt" TIMESTAMP(3),
    "settledBy" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "SupplierReturn_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "SupplierReturnLine" (
    "id" TEXT NOT NULL,
    "supplierReturnId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "takenFrom" TEXT NOT NULL,
    "replacedQuantity" INTEGER NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "SupplierReturnLine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Transporter_name_key" ON "Transporter"("name");

CREATE INDEX IF NOT EXISTS "Transporter_status_name_idx" ON "Transporter"("status", "name");

CREATE UNIQUE INDEX IF NOT EXISTS "Vehicle_number_key" ON "Vehicle"("number");

CREATE INDEX IF NOT EXISTS "Vehicle_status_own_idx" ON "Vehicle"("status", "own");

CREATE INDEX IF NOT EXISTS "Vehicle_transporterId_idx" ON "Vehicle"("transporterId");

CREATE INDEX IF NOT EXISTS "FreightRate_status_transporterId_area_idx" ON "FreightRate"("status", "transporterId", "area");

CREATE UNIQUE INDEX IF NOT EXISTS "FreightPayment_paymentNumber_key" ON "FreightPayment"("paymentNumber");

CREATE UNIQUE INDEX IF NOT EXISTS "FreightPayment_idempotencyKey_key" ON "FreightPayment"("idempotencyKey");

CREATE INDEX IF NOT EXISTS "FreightPayment_transporterId_paidOn_idx" ON "FreightPayment"("transporterId", "paidOn" DESC);

CREATE INDEX IF NOT EXISTS "FreightPayment_status_idx" ON "FreightPayment"("status");

CREATE INDEX IF NOT EXISTS "FreightPaymentLine_forType_forId_idx" ON "FreightPaymentLine"("forType", "forId");

CREATE UNIQUE INDEX IF NOT EXISTS "FreightPaymentLine_paymentId_forType_forId_key" ON "FreightPaymentLine"("paymentId", "forType", "forId");

CREATE UNIQUE INDEX IF NOT EXISTS "SupplierReturn_returnNumber_key" ON "SupplierReturn"("returnNumber");

CREATE UNIQUE INDEX IF NOT EXISTS "SupplierReturn_idempotencyKey_key" ON "SupplierReturn"("idempotencyKey");

CREATE INDEX IF NOT EXISTS "SupplierReturn_status_createdAt_idx" ON "SupplierReturn"("status", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "SupplierReturn_vendorId_idx" ON "SupplierReturn"("vendorId");

CREATE INDEX IF NOT EXISTS "SupplierReturnLine_supplierReturnId_idx" ON "SupplierReturnLine"("supplierReturnId");

CREATE INDEX IF NOT EXISTS "SupplierReturnLine_productId_idx" ON "SupplierReturnLine"("productId");

CREATE INDEX IF NOT EXISTS "SupplierReturnLine_lotId_idx" ON "SupplierReturnLine"("lotId");

CREATE INDEX IF NOT EXISTS "DispatchLoad_transporterId_createdAt_idx" ON "DispatchLoad"("transporterId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "DispatchLoad_vehicleId_createdAt_idx" ON "DispatchLoad"("vehicleId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "DispatchLoad_leftAt_idx" ON "DispatchLoad"("leftAt");

CREATE INDEX IF NOT EXISTS "GoodsReceiptNote_transporterId_idx" ON "GoodsReceiptNote"("transporterId");

DO $$ BEGIN
  ALTER TABLE "DispatchLoad" ADD CONSTRAINT "DispatchLoad_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DispatchLoad" ADD CONSTRAINT "DispatchLoad_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Vehicle" ADD CONSTRAINT "Vehicle_transporterId_fkey" FOREIGN KEY ("transporterId") REFERENCES "Transporter"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "FreightPaymentLine" ADD CONSTRAINT "FreightPaymentLine_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "FreightPayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SupplierReturnLine" ADD CONSTRAINT "SupplierReturnLine_supplierReturnId_fkey" FOREIGN KEY ("supplierReturnId") REFERENCES "SupplierReturn"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DispatchLoad" ADD CONSTRAINT "DispatchLoad_terms_chk" CHECK ("freightTerms" IN ('we_pay', 'charged', 'customer_pays') AND "otherCost" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DispatchChallan" ADD CONSTRAINT "DispatchChallan_freightShare_chk" CHECK ("freightShare" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "GoodsReceiptNote" ADD CONSTRAINT "GoodsReceiptNote_freight_chk" CHECK ("freightTerms" IN ('supplier_pays', 'we_pay', 'in_bill') AND "freightCost" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "FreightRate" ADD CONSTRAINT "FreightRate_basis_chk" CHECK ("basis" IN ('trip', 'kg', 'box', 'stop') AND "amount" > 0 AND "minimum" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "FreightPayment" ADD CONSTRAINT "FreightPayment_amount_chk" CHECK ("amount" > 0 AND "status" IN ('paid', 'cancelled'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "FreightPaymentLine" ADD CONSTRAINT "FreightPaymentLine_chk" CHECK ("amount" > 0 AND "forType" IN ('load', 'receipt'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SupplierReturn" ADD CONSTRAINT "SupplierReturn_status_chk" CHECK ("status" IN ('set_aside', 'sent', 'settled', 'cancelled') AND "wants" IN ('replacement', 'money') AND "expectedAmount" >= 0 AND "settledAmount" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SupplierReturnLine" ADD CONSTRAINT "SupplierReturnLine_qty_chk" CHECK ("quantity" > 0 AND "replacedQuantity" >= 0 AND "replacedQuantity" <= "quantity" AND "takenFrom" IN ('available', 'damaged', 'hold'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "Vehicle" ADD CONSTRAINT "Vehicle_capacity_chk" CHECK ("capacityKg" IS NULL OR "capacityKg" > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Stone is stocked in hundredths of a sq ft, so every slab adds up exactly.
INSERT INTO "UnitOfMeasure" ("id", "code", "name", "dimension", "decimalScale", "status", "sortOrder", "updatedAt")
VALUES ('uom-sqft100', 'SQFT100', 'Hundredth of a square foot (stone stock)', 'area', 0, 'active', 46, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

INSERT INTO "ReasonCode" ("id", "use", "code", "label", "needsNote", "sortOrder", "updatedAt") VALUES
  ('reason-gc04', 'receipt_correct', 'GC04', 'Freight bill came later', false, 40, CURRENT_TIMESTAMP),
  ('reason-ft01', 'freight_change', 'FT01', 'Longer distance', false, 10, CURRENT_TIMESTAMP),
  ('reason-ft02', 'freight_change', 'FT02', 'Waiting or extra stop', false, 20, CURRENT_TIMESTAMP),
  ('reason-ft03', 'freight_change', 'FT03', 'Night or festival rate', false, 30, CURRENT_TIMESTAMP),
  ('reason-ft04', 'freight_change', 'FT04', 'Vehicle was bigger', false, 40, CURRENT_TIMESTAMP),
  ('reason-ft05', 'freight_change', 'FT05', 'Agreed on the phone', false, 50, CURRENT_TIMESTAMP),
  ('reason-tp01', 'trip_cost', 'TP01', 'Waiting', false, 10, CURRENT_TIMESTAMP),
  ('reason-tp02', 'trip_cost', 'TP02', 'Toll or parking', false, 20, CURRENT_TIMESTAMP),
  ('reason-tp03', 'trip_cost', 'TP03', 'Extra labour', false, 30, CURRENT_TIMESTAMP),
  ('reason-tp04', 'trip_cost', 'TP04', 'Unloading at upper floor', false, 40, CURRENT_TIMESTAMP),
  ('reason-fx01', 'freight_cancel', 'FX01', 'Entered twice', false, 10, CURRENT_TIMESTAMP),
  ('reason-fx02', 'freight_cancel', 'FX02', 'Wrong transporter', false, 20, CURRENT_TIMESTAMP),
  ('reason-fx03', 'freight_cancel', 'FX03', 'Money was not paid', false, 30, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;

-- Buying cost with 6 decimals: stone cost is kept per hundredth of a sq ft. Widening only, no value changes.
DO $$
DECLARE item RECORD;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('PurchaseOrderLine', 'enteredUnitCost'),
    ('PurchaseOrderLine', 'unitCost'),
    ('PurchaseOrderLine', 'netUnitCost'),
    ('GoodsReceiptLine', 'unitCost'),
    ('GoodsReceiptLine', 'landedUnitCost'),
    ('InventoryLot', 'unitCost'),
    ('InventoryLotLedgerEntry', 'unitCost'),
    ('OpeningStockLine', 'unitCost'),
    ('ReturnLine', 'costSnapshot'),
    ('SalesInvoiceLine', 'costSnapshot'),
    ('SupplierReturnLine', 'unitCost')
  ) AS wide(tab, col) LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = item.tab AND column_name = item.col AND numeric_scale < 6) THEN
      EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE DECIMAL(18,6)', item.tab, item.col);
    END IF;
  END LOOP;
END $$;
