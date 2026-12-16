-- Money project 1: credit ledger, payments, adjustments, cash-outs (claude/Poshtiban_PC_Credits_Payments_Design.md).
-- CreateEnum
CREATE TYPE "LotSource" AS ENUM ('purchase', 'refund', 'goodwill', 'welcome');

-- CreateEnum
CREATE TYPE "LedgerReason" AS ENUM ('purchase', 'adjustment', 'cashout_hold', 'cashout_release', 'expire');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('created', 'pending', 'paid', 'failed', 'cancelled', 'expired');

-- CreateEnum
CREATE TYPE "AdjustmentKind" AS ENUM ('goodwill', 'refund');

-- CreateEnum
CREATE TYPE "AdjustmentStatus" AS ENUM ('prepared', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "CashoutStatus" AS ENUM ('requested', 'prepared', 'approved', 'paid', 'rejected', 'cancelled');

-- CreateTable
CREATE TABLE "credit_lot" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "source" "LotSource" NOT NULL,
    "credits" INTEGER NOT NULL,
    "tomanPerCredit" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "paymentId" TEXT,
    "adjustmentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_lot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entry" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "lotId" TEXT NOT NULL,
    "change" INTEGER NOT NULL,
    "reason" "LedgerReason" NOT NULL,
    "cashoutId" TEXT,
    "actorId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "credits" INTEGER NOT NULL,
    "amountToman" INTEGER NOT NULL,
    "offPercent" INTEGER NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'created',
    "gateway" TEXT NOT NULL,
    "authority" TEXT,
    "refId" TEXT,
    "cardPanMasked" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3),

    CONSTRAINT "payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_adjustment" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "kind" "AdjustmentKind" NOT NULL,
    "credits" INTEGER NOT NULL,
    "sourceLotId" TEXT,
    "tomanPerCredit" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "status" "AdjustmentStatus" NOT NULL DEFAULT 'prepared',
    "preparedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "rejectReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_adjustment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cashout" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "credits" INTEGER NOT NULL,
    "amountToman" INTEGER NOT NULL,
    "sheba" TEXT NOT NULL,
    "holderName" TEXT NOT NULL,
    "status" "CashoutStatus" NOT NULL DEFAULT 'requested',
    "preparedBy" TEXT,
    "approvedBy" TEXT,
    "paidBy" TEXT,
    "bankRef" TEXT,
    "payoutMethod" TEXT NOT NULL DEFAULT 'manual',
    "rejectReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cashout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "credit_lot_paymentId_key" ON "credit_lot"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "credit_lot_adjustmentId_key" ON "credit_lot"("adjustmentId");

-- CreateIndex
CREATE INDEX "credit_lot_userId_expiresAt_idx" ON "credit_lot"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX "ledger_entry_userId_idx" ON "ledger_entry"("userId");

-- CreateIndex
CREATE INDEX "ledger_entry_lotId_idx" ON "ledger_entry"("lotId");

-- CreateIndex
CREATE INDEX "ledger_entry_cashoutId_idx" ON "ledger_entry"("cashoutId");

-- CreateIndex
CREATE UNIQUE INDEX "payment_authority_key" ON "payment"("authority");

-- CreateIndex
CREATE INDEX "payment_userId_status_idx" ON "payment"("userId", "status");

-- CreateIndex
CREATE INDEX "payment_status_createdAt_idx" ON "payment"("status", "createdAt");

-- CreateIndex
CREATE INDEX "credit_adjustment_status_idx" ON "credit_adjustment"("status");

-- CreateIndex
CREATE INDEX "credit_adjustment_userId_kind_status_idx" ON "credit_adjustment"("userId", "kind", "status");

-- CreateIndex
CREATE INDEX "cashout_status_idx" ON "cashout"("status");

-- AddForeignKey
ALTER TABLE "credit_lot" ADD CONSTRAINT "credit_lot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_lotId_fkey" FOREIGN KEY ("lotId") REFERENCES "credit_lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_adjustment" ADD CONSTRAINT "credit_adjustment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashout" ADD CONSTRAINT "cashout_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Guards the application cannot give on its own under concurrent requests.
ALTER TABLE "credit_lot" ADD CONSTRAINT "credit_lot_credits_positive" CHECK ("credits" > 0);
ALTER TABLE "credit_lot" ADD CONSTRAINT "credit_lot_toman_nonneg" CHECK ("tomanPerCredit" >= 0);
ALTER TABLE "ledger_entry" ADD CONSTRAINT "ledger_entry_change_nonzero" CHECK ("change" <> 0);
ALTER TABLE "payment" ADD CONSTRAINT "payment_amount_positive" CHECK ("amountToman" > 0 AND "credits" > 0);
ALTER TABLE "credit_adjustment" ADD CONSTRAINT "credit_adjustment_credits_positive" CHECK ("credits" > 0);
ALTER TABLE "cashout" ADD CONSTRAINT "cashout_amount_positive" CHECK ("credits" > 0 AND "amountToman" > 0);

-- One open cash-out per customer.
CREATE UNIQUE INDEX "cashout_one_open_per_user" ON "cashout" ("userId") WHERE "status" IN ('requested', 'prepared', 'approved');

-- ledger_entry is append-only, like audit_log. The one change allowed is the customer erasure setting "userId" to NULL.
CREATE FUNCTION ledger_entry_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."userId" IS NULL AND OLD."userId" IS NOT NULL
     AND (to_jsonb(NEW) - 'userId') = (to_jsonb(OLD) - 'userId') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ledger_entry is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entry_no_update_delete
  BEFORE UPDATE OR DELETE ON "ledger_entry"
  FOR EACH ROW EXECUTE FUNCTION ledger_entry_append_only();

CREATE TRIGGER ledger_entry_no_truncate
  BEFORE TRUNCATE ON "ledger_entry"
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_entry_append_only();
