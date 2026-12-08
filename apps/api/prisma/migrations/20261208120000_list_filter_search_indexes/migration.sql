-- List filters and search (Dec 2026 audit). Only adds indexes; no data changes.
-- Trigram (pg_trgm) indexes make "contains" search (ILIKE '%text%') use an index instead of reading
-- the whole table; these are the searched columns that had none.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Order book and dispatch register search the lines of an order (SKU, name, brand).
CREATE INDEX IF NOT EXISTS "SalesOrderLine_sku_trgm_idx" ON "SalesOrderLine" USING GIN ("sku" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "SalesOrderLine_name_trgm_idx" ON "SalesOrderLine" USING GIN ("name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "SalesOrderLine_brand_trgm_idx" ON "SalesOrderLine" USING GIN ("brand" gin_trgm_ops);
-- Dispatch board search by product on a challan.
CREATE INDEX IF NOT EXISTS "DispatchLine_sku_trgm_idx" ON "DispatchLine" USING GIN ("sku" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "DispatchLine_name_trgm_idx" ON "DispatchLine" USING GIN ("name" gin_trgm_ops);
-- Billing names and GSTINs, searched by customers, quotes, orders and the header search.
CREATE INDEX IF NOT EXISTS "CustomerBillingProfile_name_trgm_idx" ON "CustomerBillingProfile" USING GIN ("name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "CustomerBillingProfile_gstin_trgm_idx" ON "CustomerBillingProfile" USING GIN ("gstin" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Customer_architectName_trgm_idx" ON "Customer" USING GIN ("architectName" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Customer_siteAddress_trgm_idx" ON "Customer" USING GIN ("siteAddress" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Lead_source_trgm_idx" ON "Lead" USING GIN ("source" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Lead_notes_trgm_idx" ON "Lead" USING GIN ("notes" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "LeadIntent_notes_trgm_idx" ON "LeadIntent" USING GIN ("notes" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Vendor_contactPerson_trgm_idx" ON "Vendor" USING GIN ("contactPerson" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Vendor_city_trgm_idx" ON "Vendor" USING GIN ("city" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Vendor_gstNo_trgm_idx" ON "Vendor" USING GIN ("gstNo" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Vendor_email_trgm_idx" ON "Vendor" USING GIN ("email" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Vendor_phone_trgm_idx" ON "Vendor" USING GIN ("phone" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Architect_city_trgm_idx" ON "Architect" USING GIN ("city" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Architect_email_trgm_idx" ON "Architect" USING GIN ("email" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Architect_registrationNo_trgm_idx" ON "Architect" USING GIN ("registrationNo" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Architect_phone_trgm_idx" ON "Architect" USING GIN ("phone" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "DispatchChallan_contactPhone_trgm_idx" ON "DispatchChallan" USING GIN ("contactPhone" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "InventoryLot_supplierBatch_trgm_idx" ON "InventoryLot" USING GIN ("supplierBatch" gin_trgm_ops);

-- Plain indexes for list filters and the header search's newest-first reads.
CREATE INDEX IF NOT EXISTS "SalesOrder_status_idx" ON "SalesOrder"("status");
CREATE INDEX IF NOT EXISTS "SalesOrder_ownerId_createdAt_idx" ON "SalesOrder"("ownerId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "SalesOrder_paymentStatus_idx" ON "SalesOrder"("paymentStatus");
CREATE INDEX IF NOT EXISTS "SalesOrderLine_brand_idx" ON "SalesOrderLine"("brand");
CREATE INDEX IF NOT EXISTS "SalesOrderLine_category_idx" ON "SalesOrderLine"("category");
CREATE INDEX IF NOT EXISTS "Customer_updatedAt_idx" ON "Customer"("updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "Quote_updatedAt_idx" ON "Quote"("updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "Lead_updatedAt_idx" ON "Lead"("updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "SalesInvoice_createdAt_idx" ON "SalesInvoice"("createdAt" DESC);
CREATE INDEX IF NOT EXISTS "CustomerPayment_createdAt_idx" ON "CustomerPayment"("createdAt" DESC);
