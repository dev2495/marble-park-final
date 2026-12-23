-- 23 Dec 2026, release 1: one dispatch desk, cash confirmation, reasons, shade, freight charges.
-- Additive only: new tables, and new columns that are nullable or have a default, so existing rows
-- and the previous version of the app keep working unchanged.

ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "confirmSalesNonCash" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "mixedShadeOwnerOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AppSetting" ADD COLUMN IF NOT EXISTS "showBalanceOnSlip" BOOLEAN NOT NULL DEFAULT true;

-- Freight, loading and unloading the customer pays. Already inside commercialTotal / totalAmount.
ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "charges" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "chargesTotal" DECIMAL(18,2) NOT NULL DEFAULT 0;
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "charges" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "chargesTotal" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- What the customer did not take at delivery, in base units.
ALTER TABLE "DispatchLine" ADD COLUMN IF NOT EXISTS "cameBackGood" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "DispatchLine" ADD COLUMN IF NOT EXISTS "cameBackDamaged" INTEGER NOT NULL DEFAULT 0;

-- Shade gets its own column. Until now it could sit only inside the attributes.
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "shade" TEXT;
ALTER TABLE "InventoryLot" ADD COLUMN IF NOT EXISTS "shadeNotMarked" BOOLEAN NOT NULL DEFAULT false;
UPDATE "InventoryLot" SET "shade" = UPPER(BTRIM("attributes"->>'shade'))
WHERE "shade" IS NULL AND NULLIF(BTRIM(COALESCE("attributes"->>'shade', '')), '') IS NOT NULL;
CREATE INDEX IF NOT EXISTS "InventoryLot_productId_shade_idx" ON "InventoryLot"("productId", "shade");


CREATE TABLE IF NOT EXISTS "DispatchLoad" (
    "id" TEXT NOT NULL,
    "loadNumber" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "transportMode" TEXT NOT NULL,
    "vehicleNumber" TEXT,
    "driverName" TEXT,
    "driverPhone" TEXT,
    "transporterName" TEXT,
    "freightCost" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "loadingCost" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "notes" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "leftAt" TIMESTAMP(3),
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "DispatchLoad_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PaymentRequest" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "salesOrderId" TEXT,
    "paymentMode" TEXT NOT NULL DEFAULT 'cash',
    "amount" DECIMAL(18,2) NOT NULL,
    "reference" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "receivedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "requestedBy" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionReason" TEXT,
    "paymentId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "PaymentRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CustomerPaymentChange" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "changedBy" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerPaymentChange_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ReasonCode" (
    "id" TEXT NOT NULL,
    "use" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "needsNote" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReasonCode_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ReasonUse" (
    "id" TEXT NOT NULL,
    "use" TEXT NOT NULL,
    "reasonCodeId" TEXT,
    "label" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3),
    "unit" TEXT,
    "amount" DECIMAL(18,2),
    "actorUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReasonUse_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DispatchLoad_loadNumber_key" ON "DispatchLoad"("loadNumber");

CREATE UNIQUE INDEX IF NOT EXISTS "DispatchLoad_idempotencyKey_key" ON "DispatchLoad"("idempotencyKey");

CREATE INDEX IF NOT EXISTS "DispatchLoad_createdAt_idx" ON "DispatchLoad"("createdAt" DESC);

CREATE INDEX IF NOT EXISTS "DispatchLoad_vehicleNumber_idx" ON "DispatchLoad"("vehicleNumber");

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentRequest_idempotencyKey_key" ON "PaymentRequest"("idempotencyKey");

CREATE UNIQUE INDEX IF NOT EXISTS "PaymentRequest_paymentId_key" ON "PaymentRequest"("paymentId");

CREATE INDEX IF NOT EXISTS "PaymentRequest_status_requestedAt_idx" ON "PaymentRequest"("status", "requestedAt");

CREATE INDEX IF NOT EXISTS "PaymentRequest_customerId_status_idx" ON "PaymentRequest"("customerId", "status");

CREATE INDEX IF NOT EXISTS "PaymentRequest_salesOrderId_status_idx" ON "PaymentRequest"("salesOrderId", "status");

CREATE INDEX IF NOT EXISTS "PaymentRequest_requestedBy_status_idx" ON "PaymentRequest"("requestedBy", "status");

CREATE INDEX IF NOT EXISTS "CustomerPaymentChange_paymentId_changedAt_idx" ON "CustomerPaymentChange"("paymentId", "changedAt" DESC);

CREATE UNIQUE INDEX IF NOT EXISTS "ReasonCode_code_key" ON "ReasonCode"("code");

CREATE INDEX IF NOT EXISTS "ReasonCode_use_status_sortOrder_idx" ON "ReasonCode"("use", "status", "sortOrder");

CREATE UNIQUE INDEX IF NOT EXISTS "ReasonCode_use_label_key" ON "ReasonCode"("use", "label");

CREATE INDEX IF NOT EXISTS "ReasonUse_use_createdAt_idx" ON "ReasonUse"("use", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "ReasonUse_reasonCodeId_idx" ON "ReasonUse"("reasonCodeId");

CREATE INDEX IF NOT EXISTS "ReasonUse_entityType_entityId_idx" ON "ReasonUse"("entityType", "entityId");

ALTER TABLE "DispatchChallan" ADD COLUMN IF NOT EXISTS "loadId" TEXT;
CREATE INDEX IF NOT EXISTS "DispatchChallan_loadId_idx" ON "DispatchChallan"("loadId");

DO $$ BEGIN
  ALTER TABLE "DispatchChallan" ADD CONSTRAINT "DispatchChallan_loadId_fkey" FOREIGN KEY ("loadId") REFERENCES "DispatchLoad"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The database itself refuses figures that make no sense.

DO $$ BEGIN
  ALTER TABLE "Quote" ADD CONSTRAINT "Quote_chargesTotal_chk" CHECK ("chargesTotal" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "SalesOrder" ADD CONSTRAINT "SalesOrder_chargesTotal_chk" CHECK ("chargesTotal" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DispatchLine" ADD CONSTRAINT "DispatchLine_cameBack_chk" CHECK ("cameBackGood" >= 0 AND "cameBackDamaged" >= 0 AND "cameBackGood" + "cameBackDamaged" <= "dispatchedQuantity");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DispatchLoad" ADD CONSTRAINT "DispatchLoad_costs_chk" CHECK ("freightCost" >= 0 AND "loadingCost" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "DispatchLoad" ADD CONSTRAINT "DispatchLoad_mode_chk" CHECK ("transportMode" IN ('own_vehicle', 'transporter', 'self_pickup'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_amount_chk" CHECK ("amount" > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_status_chk" CHECK (("status" = 'confirmed') = ("paymentId" IS NOT NULL) AND "status" IN ('waiting', 'confirmed', 'not_received', 'withdrawn'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Starting lists. After this the Reasons screen is the truth: running this again changes nothing.
INSERT INTO "ReasonCode" ("id", "use", "code", "label", "needsNote", "sortOrder", "updatedAt") VALUES
  ('reason-oc01', 'order_cancel', 'OC01', 'Customer changed their mind', false, 10, CURRENT_TIMESTAMP),
  ('reason-oc02', 'order_cancel', 'OC02', 'Supplier cannot deliver', false, 20, CURRENT_TIMESTAMP),
  ('reason-oc03', 'order_cancel', 'OC03', 'Price not agreed', false, 30, CURRENT_TIMESTAMP),
  ('reason-oc04', 'order_cancel', 'OC04', 'Entered by mistake', false, 40, CURRENT_TIMESTAMP),
  ('reason-oc05', 'order_cancel', 'OC05', 'Customer did not pay', false, 50, CURRENT_TIMESTAMP),
  ('reason-qc01', 'quote_cancel', 'QC01', 'Replaced by a new quote', false, 10, CURRENT_TIMESTAMP),
  ('reason-qc02', 'quote_cancel', 'QC02', 'Entered by mistake', false, 20, CURRENT_TIMESTAMP),
  ('reason-qc03', 'quote_cancel', 'QC03', 'Customer asked to cancel', false, 30, CURRENT_TIMESTAMP),
  ('reason-ql01', 'quote_lost', 'QL01', 'Price too high', false, 10, CURRENT_TIMESTAMP),
  ('reason-ql02', 'quote_lost', 'QL02', 'Bought from another shop', false, 20, CURRENT_TIMESTAMP),
  ('reason-ql03', 'quote_lost', 'QL03', 'Item not available', false, 30, CURRENT_TIMESTAMP),
  ('reason-ql04', 'quote_lost', 'QL04', 'Project stopped', false, 40, CURRENT_TIMESTAMP),
  ('reason-ql05', 'quote_lost', 'QL05', 'Customer not replying', false, 50, CURRENT_TIMESTAMP),
  ('reason-qr01', 'quote_close_rest', 'QR01', 'Customer does not need the rest', false, 10, CURRENT_TIMESTAMP),
  ('reason-qr02', 'quote_close_rest', 'QR02', 'Bought the rest elsewhere', false, 20, CURRENT_TIMESTAMP),
  ('reason-qr03', 'quote_close_rest', 'QR03', 'Items not available', false, 30, CURRENT_TIMESTAMP),
  ('reason-pr01', 'price_refused', 'PR01', 'Below our cost', false, 10, CURRENT_TIMESTAMP),
  ('reason-pr02', 'price_refused', 'PR02', 'Discount is too high', false, 20, CURRENT_TIMESTAMP),
  ('reason-pr03', 'price_refused', 'PR03', 'Ask the customer for more quantity', false, 30, CURRENT_TIMESTAMP),
  ('reason-pr04', 'price_refused', 'PR04', 'Send it again with changes', true, 40, CURRENT_TIMESTAMP),
  ('reason-pa01', 'price_approved', 'PA01', 'Repeat customer', false, 10, CURRENT_TIMESTAMP),
  ('reason-pa02', 'price_approved', 'PA02', 'Large order', false, 20, CURRENT_TIMESTAMP),
  ('reason-pa03', 'price_approved', 'PA03', 'Matching another shop', false, 30, CURRENT_TIMESTAMP),
  ('reason-pa04', 'price_approved', 'PA04', 'Clearing old stock', false, 40, CURRENT_TIMESTAMP),
  ('reason-rc01', 'request_cancel', 'RC01', 'Customer not interested', false, 10, CURRENT_TIMESTAMP),
  ('reason-rc02', 'request_cancel', 'RC02', 'Entered twice', false, 20, CURRENT_TIMESTAMP),
  ('reason-rc03', 'request_cancel', 'RC03', 'Entered by mistake', false, 30, CURRENT_TIMESTAMP),
  ('reason-sp01', 'salesperson_change', 'SP01', 'Salesperson on leave', false, 10, CURRENT_TIMESTAMP),
  ('reason-sp02', 'salesperson_change', 'SP02', 'Customer asked for this person', false, 20, CURRENT_TIMESTAMP),
  ('reason-sp03', 'salesperson_change', 'SP03', 'Wrong person was chosen', false, 30, CURRENT_TIMESTAMP),
  ('reason-sp04', 'salesperson_change', 'SP04', 'Salesperson has left', false, 40, CURRENT_TIMESTAMP),
  ('reason-lr01', 'line_reduce', 'LR01', 'Customer needs less', false, 10, CURRENT_TIMESTAMP),
  ('reason-lr02', 'line_reduce', 'LR02', 'Item not available', false, 20, CURRENT_TIMESTAMP),
  ('reason-lr03', 'line_reduce', 'LR03', 'Entered by mistake', false, 30, CURRENT_TIMESTAMP),
  ('reason-li01', 'line_increase', 'LI01', 'Customer needs more', false, 10, CURRENT_TIMESTAMP),
  ('reason-li02', 'line_increase', 'LI02', 'Extra for cutting', false, 20, CURRENT_TIMESTAMP),
  ('reason-li03', 'line_increase', 'LI03', 'Entered too little', false, 30, CURRENT_TIMESTAMP),
  ('reason-sm01', 'stock_move', 'SM01', 'Other order is urgent', false, 10, CURRENT_TIMESTAMP),
  ('reason-sm02', 'stock_move', 'SM02', 'Customer is not ready to take it', false, 20, CURRENT_TIMESTAMP),
  ('reason-sm03', 'stock_move', 'SM03', 'Customer has not paid', false, 30, CURRENT_TIMESTAMP),
  ('reason-sm04', 'stock_move', 'SM04', 'Held on the wrong order', false, 40, CURRENT_TIMESTAMP),
  ('reason-co01', 'complete_only', 'CO01', 'Customer wants everything together', false, 10, CURRENT_TIMESTAMP),
  ('reason-co02', 'complete_only', 'CO02', 'Site can take only one delivery', false, 20, CURRENT_TIMESTAMP),
  ('reason-co03', 'complete_only', 'CO03', 'Customer agreed to part delivery', false, 30, CURRENT_TIMESTAMP),
  ('reason-co04', 'complete_only', 'CO04', 'Some items are needed first', false, 40, CURRENT_TIMESTAMP),
  ('reason-fc01', 'charges_change', 'FC01', 'Rate agreed with the customer', false, 10, CURRENT_TIMESTAMP),
  ('reason-fc02', 'charges_change', 'FC02', 'Vehicle size changed', false, 20, CURRENT_TIMESTAMP),
  ('reason-fc03', 'charges_change', 'FC03', 'Customer will arrange transport', false, 30, CURRENT_TIMESTAMP),
  ('reason-fc04', 'charges_change', 'FC04', 'Entered by mistake', false, 40, CURRENT_TIMESTAMP),
  ('reason-ps01', 'part_send', 'PS01', 'Customer agreed to part delivery', false, 10, CURRENT_TIMESTAMP),
  ('reason-ps02', 'part_send', 'PS02', 'Site needs these items first', false, 20, CURRENT_TIMESTAMP),
  ('reason-ps03', 'part_send', 'PS03', 'Rest is delayed by the supplier', false, 30, CURRENT_TIMESTAMP),
  ('reason-mx01', 'mixed_shades', 'MX01', 'Customer saw both and agreed', false, 10, CURRENT_TIMESTAMP),
  ('reason-mx02', 'mixed_shades', 'MX02', 'For different rooms', false, 20, CURRENT_TIMESTAMP),
  ('reason-mx03', 'mixed_shades', 'MX03', 'Shades look the same side by side', false, 30, CURRENT_TIMESTAMP),
  ('reason-sc01', 'slip_cancel', 'SC01', 'Vehicle did not come', false, 10, CURRENT_TIMESTAMP),
  ('reason-sc02', 'slip_cancel', 'SC02', 'Customer asked to wait', false, 20, CURRENT_TIMESTAMP),
  ('reason-sc03', 'slip_cancel', 'SC03', 'Wrong items on the slip', false, 30, CURRENT_TIMESTAMP),
  ('reason-sc04', 'slip_cancel', 'SC04', 'Goods came back to the godown', false, 40, CURRENT_TIMESTAMP),
  ('reason-df01', 'delivery_failed', 'DF01', 'Site was closed', false, 10, CURRENT_TIMESTAMP),
  ('reason-df02', 'delivery_failed', 'DF02', 'Customer not reachable', false, 20, CURRENT_TIMESTAMP),
  ('reason-df03', 'delivery_failed', 'DF03', 'Vehicle problem', false, 30, CURRENT_TIMESTAMP),
  ('reason-df04', 'delivery_failed', 'DF04', 'Customer refused the goods', false, 40, CURRENT_TIMESTAMP),
  ('reason-df05', 'delivery_failed', 'DF05', 'Wrong address', false, 50, CURRENT_TIMESTAMP),
  ('reason-ds01', 'delivery_short', 'DS01', 'Broken on the way', false, 10, CURRENT_TIMESTAMP),
  ('reason-ds02', 'delivery_short', 'DS02', 'Customer refused some pieces', false, 20, CURRENT_TIMESTAMP),
  ('reason-ds03', 'delivery_short', 'DS03', 'Shade does not match', false, 30, CURRENT_TIMESTAMP),
  ('reason-ds04', 'delivery_short', 'DS04', 'Wrong item loaded', false, 40, CURRENT_TIMESTAMP),
  ('reason-ds05', 'delivery_short', 'DS05', 'No space at the site', false, 50, CURRENT_TIMESTAMP),
  ('reason-cr01', 'customer_return', 'CR01', 'Extra quantity left over', false, 10, CURRENT_TIMESTAMP),
  ('reason-cr02', 'customer_return', 'CR02', 'Broken on arrival', false, 20, CURRENT_TIMESTAMP),
  ('reason-cr03', 'customer_return', 'CR03', 'Shade does not match', false, 30, CURRENT_TIMESTAMP),
  ('reason-cr04', 'customer_return', 'CR04', 'Wrong item delivered', false, 40, CURRENT_TIMESTAMP),
  ('reason-cr05', 'customer_return', 'CR05', 'Customer changed their mind', false, 50, CURRENT_TIMESTAMP),
  ('reason-ct01', 'stock_count', 'CT01', 'Cutting wastage', false, 10, CURRENT_TIMESTAMP),
  ('reason-ct02', 'stock_count', 'CT02', 'Broken in the godown', false, 20, CURRENT_TIMESTAMP),
  ('reason-ct03', 'stock_count', 'CT03', 'Counted wrong earlier', false, 30, CURRENT_TIMESTAMP),
  ('reason-ct04', 'stock_count', 'CT04', 'Not entered earlier', false, 40, CURRENT_TIMESTAMP),
  ('reason-ct05', 'stock_count', 'CT05', 'Not found', false, 50, CURRENT_TIMESTAMP),
  ('reason-sa01', 'stock_adjust', 'SA01', 'Counted wrong earlier', false, 10, CURRENT_TIMESTAMP),
  ('reason-sa02', 'stock_adjust', 'SA02', 'Used in the showroom', false, 20, CURRENT_TIMESTAMP),
  ('reason-sa03', 'stock_adjust', 'SA03', 'Given as a sample', false, 30, CURRENT_TIMESTAMP),
  ('reason-sa04', 'stock_adjust', 'SA04', 'Wrong item was entered', false, 40, CURRENT_TIMESTAMP),
  ('reason-sd01', 'stock_damage', 'SD01', 'Broken in the godown', false, 10, CURRENT_TIMESTAMP),
  ('reason-sd02', 'stock_damage', 'SD02', 'Broken while loading', false, 20, CURRENT_TIMESTAMP),
  ('reason-sd03', 'stock_damage', 'SD03', 'Water damage', false, 30, CURRENT_TIMESTAMP),
  ('reason-sd04', 'stock_damage', 'SD04', 'Repaired and fit to sell', false, 40, CURRENT_TIMESTAMP),
  ('reason-sr01', 'stock_refused', 'SR01', 'Count it again', false, 10, CURRENT_TIMESTAMP),
  ('reason-sr02', 'stock_refused', 'SR02', 'Quantity looks wrong', false, 20, CURRENT_TIMESTAMP),
  ('reason-sr03', 'stock_refused', 'SR03', 'More details are needed', true, 30, CURRENT_TIMESTAMP),
  ('reason-os01', 'opening_stock', 'OS01', 'Entered by mistake', false, 10, CURRENT_TIMESTAMP),
  ('reason-os02', 'opening_stock', 'OS02', 'File had wrong quantities', false, 20, CURRENT_TIMESTAMP),
  ('reason-os03', 'opening_stock', 'OS03', 'Old stock, cost not known', false, 30, CURRENT_TIMESTAMP),
  ('reason-so01', 'period_reopen', 'SO01', 'An entry was missed', false, 10, CURRENT_TIMESTAMP),
  ('reason-so02', 'period_reopen', 'SO02', 'A wrong entry must be corrected', false, 20, CURRENT_TIMESTAMP),
  ('reason-tc01', 'transfer_cancel', 'TC01', 'Entered by mistake', false, 10, CURRENT_TIMESTAMP),
  ('reason-tc02', 'transfer_cancel', 'TC02', 'Goods are not needed there', false, 20, CURRENT_TIMESTAMP),
  ('reason-tc03', 'transfer_cancel', 'TC03', 'Vehicle did not go', false, 30, CURRENT_TIMESTAMP),
  ('reason-dm01', 'sample_move', 'DM01', 'Display was changed', false, 10, CURRENT_TIMESTAMP),
  ('reason-dm02', 'sample_move', 'DM02', 'Sample is broken', false, 20, CURRENT_TIMESTAMP),
  ('reason-dm03', 'sample_move', 'DM03', 'Moved to another showroom', false, 30, CURRENT_TIMESTAMP),
  ('reason-dm04', 'sample_move', 'DM04', 'Design is discontinued', false, 40, CURRENT_TIMESTAMP),
  ('reason-lp01', 'label_print', 'LP01', 'Label was damaged', false, 10, CURRENT_TIMESTAMP),
  ('reason-lp02', 'label_print', 'LP02', 'Printer problem', false, 20, CURRENT_TIMESTAMP),
  ('reason-lp03', 'label_print', 'LP03', 'Wrong label was printed', false, 30, CURRENT_TIMESTAMP),
  ('reason-lp04', 'label_print', 'LP04', 'New stock arrived', false, 40, CURRENT_TIMESTAMP),
  ('reason-pc01', 'po_cancel', 'PC01', 'Supplier cannot deliver', false, 10, CURRENT_TIMESTAMP),
  ('reason-pc02', 'po_cancel', 'PC02', 'Ordered from another supplier', false, 20, CURRENT_TIMESTAMP),
  ('reason-pc03', 'po_cancel', 'PC03', 'Customer cancelled', false, 30, CURRENT_TIMESTAMP),
  ('reason-pc04', 'po_cancel', 'PC04', 'Entered by mistake', false, 40, CURRENT_TIMESTAMP),
  ('reason-gn01', 'receipt_no_po', 'GN01', 'Supplier sent extra', false, 10, CURRENT_TIMESTAMP),
  ('reason-gn02', 'receipt_no_po', 'GN02', 'Bought locally', false, 20, CURRENT_TIMESTAMP),
  ('reason-gn03', 'receipt_no_po', 'GN03', 'PO not raised in time', false, 30, CURRENT_TIMESTAMP),
  ('reason-gn04', 'receipt_no_po', 'GN04', 'Free sample', false, 40, CURRENT_TIMESTAMP),
  ('reason-gd01', 'receipt_damage', 'GD01', 'Broken in transit', false, 10, CURRENT_TIMESTAMP),
  ('reason-gd02', 'receipt_damage', 'GD02', 'Bad packing', false, 20, CURRENT_TIMESTAMP),
  ('reason-gd03', 'receipt_damage', 'GD03', 'Factory defect', false, 30, CURRENT_TIMESTAMP),
  ('reason-gd04', 'receipt_damage', 'GD04', 'Broken while unloading', false, 40, CURRENT_TIMESTAMP),
  ('reason-gc01', 'receipt_correct', 'GC01', 'Quantity was typed wrong', false, 10, CURRENT_TIMESTAMP),
  ('reason-gc02', 'receipt_correct', 'GC02', 'Wrong item was chosen', false, 20, CURRENT_TIMESTAMP),
  ('reason-gc03', 'receipt_correct', 'GC03', 'Entered twice', false, 30, CURRENT_TIMESTAMP),
  ('reason-br01', 'cost_fix', 'BR01', 'Supplier bill came later', false, 10, CURRENT_TIMESTAMP),
  ('reason-br02', 'cost_fix', 'BR02', 'Rate was typed wrong', false, 20, CURRENT_TIMESTAMP),
  ('reason-br03', 'cost_fix', 'BR03', 'Supplier gave a new rate', false, 30, CURRENT_TIMESTAMP),
  ('reason-vr01', 'supplier_return', 'VR01', 'Broken on arrival', false, 10, CURRENT_TIMESTAMP),
  ('reason-vr02', 'supplier_return', 'VR02', 'Wrong item sent', false, 20, CURRENT_TIMESTAMP),
  ('reason-vr03', 'supplier_return', 'VR03', 'Wrong shade', false, 30, CURRENT_TIMESTAMP),
  ('reason-vr04', 'supplier_return', 'VR04', 'Extra quantity sent', false, 40, CURRENT_TIMESTAMP),
  ('reason-cn01', 'cash_not_received', 'CN01', 'Cash was not handed over', false, 10, CURRENT_TIMESTAMP),
  ('reason-cn02', 'cash_not_received', 'CN02', 'Amount is different', false, 20, CURRENT_TIMESTAMP),
  ('reason-cn03', 'cash_not_received', 'CN03', 'Entered twice', false, 30, CURRENT_TIMESTAMP),
  ('reason-cn04', 'cash_not_received', 'CN04', 'Customer paid another way', false, 40, CURRENT_TIMESTAMP),
  ('reason-px01', 'payment_cancel', 'PX01', 'Entered twice', false, 10, CURRENT_TIMESTAMP),
  ('reason-px02', 'payment_cancel', 'PX02', 'Cheque bounced', false, 20, CURRENT_TIMESTAMP),
  ('reason-px03', 'payment_cancel', 'PX03', 'Wrong customer or order', false, 30, CURRENT_TIMESTAMP),
  ('reason-px04', 'payment_cancel', 'PX04', 'Money did not come', false, 40, CURRENT_TIMESTAMP),
  ('reason-pe01', 'payment_correct', 'PE01', 'Date was wrong', false, 10, CURRENT_TIMESTAMP),
  ('reason-pe02', 'payment_correct', 'PE02', 'Amount was typed wrong', false, 20, CURRENT_TIMESTAMP),
  ('reason-pe03', 'payment_correct', 'PE03', 'Reference was wrong', false, 30, CURRENT_TIMESTAMP),
  ('reason-pe04', 'payment_correct', 'PE04', 'Wrong payment type was chosen', false, 40, CURRENT_TIMESTAMP),
  ('reason-ix01', 'invoice_cancel', 'IX01', 'Wrong bill-to name', false, 10, CURRENT_TIMESTAMP),
  ('reason-ix02', 'invoice_cancel', 'IX02', 'Wrong items or rate', false, 20, CURRENT_TIMESTAMP),
  ('reason-ix03', 'invoice_cancel', 'IX03', 'Order was cancelled', false, 30, CURRENT_TIMESTAMP),
  ('reason-mm01', 'money_move', 'MM01', 'Order was cancelled', false, 10, CURRENT_TIMESTAMP),
  ('reason-mm02', 'money_move', 'MM02', 'Customer paid extra', false, 20, CURRENT_TIMESTAMP),
  ('reason-mm03', 'money_move', 'MM03', 'Paid against the wrong order', false, 30, CURRENT_TIMESTAMP),
  ('reason-ch01', 'credit_hold', 'CH01', 'Old payment is pending', false, 10, CURRENT_TIMESTAMP),
  ('reason-ch02', 'credit_hold', 'CH02', 'Cheque bounced', false, 20, CURRENT_TIMESTAMP),
  ('reason-ch03', 'credit_hold', 'CH03', 'Over the credit limit', false, 30, CURRENT_TIMESTAMP),
  ('reason-mr01', 'price_change', 'MR01', 'New price list from the company', false, 10, CURRENT_TIMESTAMP),
  ('reason-mr02', 'price_change', 'MR02', 'Price was typed wrong', false, 20, CURRENT_TIMESTAMP),
  ('reason-mr03', 'price_change', 'MR03', 'Tax rate changed', false, 30, CURRENT_TIMESTAMP),
  ('reason-dc01', 'duplicate_customer', 'DC01', 'Different person, same name', false, 10, CURRENT_TIMESTAMP),
  ('reason-dc02', 'duplicate_customer', 'DC02', 'Family shares a phone number', false, 20, CURRENT_TIMESTAMP),
  ('reason-dc03', 'duplicate_customer', 'DC03', 'Second business of the same person', false, 30, CURRENT_TIMESTAMP),
  ('reason-ir01', 'item_regular', 'IR01', 'We will stock it from now', false, 10, CURRENT_TIMESTAMP),
  ('reason-ir02', 'item_regular', 'IR02', 'Customers ask for it often', false, 20, CURRENT_TIMESTAMP),
  ('reason-tx01', 'target_cancel', 'TX01', 'Entered by mistake', false, 10, CURRENT_TIMESTAMP),
  ('reason-tx02', 'target_cancel', 'TX02', 'Target was changed', false, 20, CURRENT_TIMESTAMP),
  ('reason-tx03', 'target_cancel', 'TX03', 'Salesperson has left', false, 30, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
