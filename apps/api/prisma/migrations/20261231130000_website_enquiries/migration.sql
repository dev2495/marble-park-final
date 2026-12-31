-- Enquiries left on www.marblepark.in. Adds one table; nothing existing changes.
-- CreateTable
CREATE TABLE "WebsiteEnquiry" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "city" TEXT NOT NULL DEFAULT '',
    "needs" JSONB NOT NULL DEFAULT '[]',
    "note" TEXT NOT NULL DEFAULT '',
    "product" TEXT NOT NULL DEFAULT '',
    "prefer" TEXT NOT NULL DEFAULT 'call',
    "page" TEXT NOT NULL DEFAULT '',
    "campaign" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'new',
    "handledBy" TEXT,
    "contactedAt" TIMESTAMP(3),
    "customerId" TEXT,
    "leadId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebsiteEnquiry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebsiteEnquiry_status_createdAt_idx" ON "WebsiteEnquiry"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "WebsiteEnquiry_createdAt_idx" ON "WebsiteEnquiry"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "WebsiteEnquiry_mobile_idx" ON "WebsiteEnquiry"("mobile");
