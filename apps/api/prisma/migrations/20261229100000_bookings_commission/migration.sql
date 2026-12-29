-- Daily stock bookings, and architect commission on orders made from now on. Adds only; nothing existing changes.
-- AlterTable
ALTER TABLE "SalesOrder" ADD COLUMN     "architectId" TEXT,
ADD COLUMN     "architectName" TEXT;

-- CreateTable
CREATE TABLE "StockBooking" (
    "id" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "salesOrderId" TEXT NOT NULL,
    "salesOrderLineId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "salespersonId" TEXT,
    "salespersonName" TEXT NOT NULL,
    "itemName" TEXT NOT NULL,
    "itemDetail" TEXT NOT NULL DEFAULT '',
    "batchText" TEXT NOT NULL DEFAULT '',
    "quantity" INTEGER NOT NULL,
    "quantityText" TEXT NOT NULL,
    "oldQuantity" INTEGER,
    "oldQuantityText" TEXT,
    "reason" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pendingSince" TIMESTAMP(3) NOT NULL,
    "acknowledgedBy" TEXT,
    "acknowledgedName" TEXT,
    "acknowledgedAt" TIMESTAMP(3),

    CONSTRAINT "StockBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArchitectCommission" (
    "id" TEXT NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "architectId" TEXT NOT NULL,
    "architectName" TEXT NOT NULL,
    "applicable" BOOLEAN NOT NULL,
    "percent" DECIMAL(6,3) NOT NULL DEFAULT 0,
    "eligibleAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "excludedAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "commissionAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "paidAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArchitectCommission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArchitectCommissionAdjustment" (
    "id" TEXT NOT NULL,
    "commissionId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "before" JSONB NOT NULL DEFAULT '{}',
    "after" JSONB NOT NULL DEFAULT '{}',
    "userId" TEXT NOT NULL,
    "userName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArchitectCommissionAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArchitectCommissionPayment" (
    "id" TEXT NOT NULL,
    "paymentNumber" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "architectId" TEXT NOT NULL,
    "architectName" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "mode" TEXT NOT NULL,
    "reference" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'posted',
    "cancelReason" TEXT,
    "cancelledBy" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArchitectCommissionPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArchitectCommissionPaymentLine" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "commissionId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "ArchitectCommissionPaymentLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockBooking_status_pendingSince_idx" ON "StockBooking"("status", "pendingSince");

-- CreateIndex
CREATE INDEX "StockBooking_salesOrderLineId_status_idx" ON "StockBooking"("salesOrderLineId", "status");

-- CreateIndex
CREATE INDEX "StockBooking_createdAt_idx" ON "StockBooking"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "StockBooking_salespersonId_status_idx" ON "StockBooking"("salespersonId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ArchitectCommission_salesOrderId_key" ON "ArchitectCommission"("salesOrderId");

-- CreateIndex
CREATE INDEX "ArchitectCommission_architectId_idx" ON "ArchitectCommission"("architectId");

-- CreateIndex
CREATE INDEX "ArchitectCommission_createdAt_idx" ON "ArchitectCommission"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "ArchitectCommissionAdjustment_commissionId_createdAt_idx" ON "ArchitectCommissionAdjustment"("commissionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ArchitectCommissionPayment_paymentNumber_key" ON "ArchitectCommissionPayment"("paymentNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ArchitectCommissionPayment_idempotencyKey_key" ON "ArchitectCommissionPayment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ArchitectCommissionPayment_architectId_paidOn_idx" ON "ArchitectCommissionPayment"("architectId", "paidOn" DESC);

-- CreateIndex
CREATE INDEX "ArchitectCommissionPaymentLine_paymentId_idx" ON "ArchitectCommissionPaymentLine"("paymentId");

-- CreateIndex
CREATE INDEX "ArchitectCommissionPaymentLine_commissionId_idx" ON "ArchitectCommissionPaymentLine"("commissionId");

-- CreateIndex
CREATE INDEX "SalesOrder_architectId_idx" ON "SalesOrder"("architectId");

-- AddForeignKey
ALTER TABLE "ArchitectCommissionAdjustment" ADD CONSTRAINT "ArchitectCommissionAdjustment_commissionId_fkey" FOREIGN KEY ("commissionId") REFERENCES "ArchitectCommission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArchitectCommissionPaymentLine" ADD CONSTRAINT "ArchitectCommissionPaymentLine_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "ArchitectCommissionPayment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArchitectCommissionPaymentLine" ADD CONSTRAINT "ArchitectCommissionPaymentLine_commissionId_fkey" FOREIGN KEY ("commissionId") REFERENCES "ArchitectCommission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

