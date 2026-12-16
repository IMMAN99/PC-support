-- CreateEnum
CREATE TYPE "JobKind" AS ENUM ('remote', 'onsite');

-- CreateEnum
CREATE TYPE "QuoteKind" AS ENUM ('job', 'visit_fee');

-- CreateEnum
CREATE TYPE "QuoteStatus" AS ENUM ('sent', 'accepted', 'declined', 'cancelled', 'not_fixed', 'done', 'charged');

-- CreateEnum
CREATE TYPE "DisputeStatus" AS ENUM ('open', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "PayMethod" AS ENUM ('credits', 'direct');

-- CreateEnum
CREATE TYPE "DebtReason" AS ENUM ('direct_job', 'dispute_refund', 'repayment');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "LedgerReason" ADD VALUE 'job_hold';
ALTER TYPE "LedgerReason" ADD VALUE 'job_release';

-- AlterTable
ALTER TABLE "ledger_entry" ADD COLUMN     "quoteId" TEXT;

-- CreateTable
CREATE TABLE "price_item" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "JobKind" NOT NULL,
    "credits" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "price_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "free_check" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "free_check_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quote" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" "QuoteKind" NOT NULL,
    "technicianId" TEXT,
    "customerId" TEXT,
    "phone" TEXT,
    "deviceId" TEXT,
    "priceItemId" TEXT,
    "reason" TEXT,
    "listCredits" INTEGER NOT NULL,
    "offPercent" INTEGER NOT NULL DEFAULT 0,
    "credits" INTEGER NOT NULL,
    "status" "QuoteStatus" NOT NULL,
    "payMethod" "PayMethod",
    "tomanValue" INTEGER,
    "acceptedAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    "chargedAt" TIMESTAMP(3),
    "chargedBy" TEXT,
    "refundedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispute" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "customerId" TEXT,
    "reason" TEXT NOT NULL,
    "status" "DisputeStatus" NOT NULL DEFAULT 'open',
    "decidedBy" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "dispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tech_debt" (
    "id" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "quoteId" TEXT,
    "change" INTEGER NOT NULL,
    "reason" "DebtReason" NOT NULL,
    "bankRef" TEXT,
    "actorId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tech_debt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "free_check_requestId_key" ON "free_check"("requestId");

-- CreateIndex
CREATE UNIQUE INDEX "free_check_phone_key" ON "free_check"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "free_check_deviceId_key" ON "free_check"("deviceId");

-- CreateIndex
CREATE INDEX "quote_requestId_idx" ON "quote"("requestId");

-- CreateIndex
CREATE INDEX "quote_customerId_idx" ON "quote"("customerId");

-- CreateIndex
CREATE INDEX "quote_status_doneAt_idx" ON "quote"("status", "doneAt");

-- CreateIndex
CREATE UNIQUE INDEX "dispute_quoteId_key" ON "dispute"("quoteId");

-- CreateIndex
CREATE INDEX "tech_debt_technicianId_idx" ON "tech_debt"("technicianId");

-- CreateIndex
CREATE INDEX "ledger_entry_quoteId_idx" ON "ledger_entry"("quoteId");

-- AddForeignKey
ALTER TABLE "free_check" ADD CONSTRAINT "free_check_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "service_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote" ADD CONSTRAINT "quote_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "service_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quote" ADD CONSTRAINT "quote_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute" ADD CONSTRAINT "dispute_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "quote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute" ADD CONSTRAINT "dispute_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Money sanity checks
ALTER TABLE "price_item" ADD CONSTRAINT "price_item_credits_positive" CHECK ("credits" > 0);
ALTER TABLE "quote" ADD CONSTRAINT "quote_credits_valid" CHECK ("credits" >= 0 AND "listCredits" > 0 AND "offPercent" BETWEEN 0 AND 100);
ALTER TABLE "tech_debt" ADD CONSTRAINT "tech_debt_change_nonzero" CHECK ("change" <> 0);

-- At most one live quote of each kind per request
CREATE UNIQUE INDEX "quote_one_live_per_request_kind" ON "quote" ("requestId", "kind") WHERE "status" IN ('sent', 'accepted', 'done');

-- tech_debt is append-only, like ledger_entry
CREATE FUNCTION tech_debt_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'tech_debt is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tech_debt_no_update_delete
  BEFORE UPDATE OR DELETE ON "tech_debt"
  FOR EACH ROW EXECUTE FUNCTION tech_debt_append_only();

CREATE TRIGGER tech_debt_no_truncate
  BEFORE TRUNCATE ON "tech_debt"
  FOR EACH STATEMENT EXECUTE FUNCTION tech_debt_append_only();

-- Starting price list: the site's example jobs (owner can edit)
INSERT INTO "price_item" ("id", "name", "kind", "credits", "updatedAt") VALUES
  (gen_random_uuid(), 'نصب یا راه‌اندازی یک نرم‌افزار', 'remote', 30, now()),
  (gen_random_uuid(), 'رفع مشکل درایور یا چاپگر', 'remote', 30, now()),
  (gen_random_uuid(), 'ویروس‌زدایی و پاک‌سازی سیستم', 'remote', 60, now()),
  (gen_random_uuid(), 'نصب ویندوز و درایورها', 'onsite', 90, now());
