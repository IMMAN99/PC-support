-- Money project 4: technician pay and wallet (claude/Poshtiban_PC_Technician_Pay_Design.md)

-- CreateEnum
CREATE TYPE "WalletReason" AS ENUM ('job_earning', 'earning_reversal', 'direct_job_share', 'dispute_refund', 'repayment', 'payout_hold', 'payout_release');
CREATE TYPE "PayoutStatus" AS ENUM ('requested', 'prepared', 'approved', 'paid', 'rejected', 'cancelled');

-- AlterTable: bank details live on the user (admins doing technician work have no technician profile)
ALTER TABLE "user" ADD COLUMN "payoutSheba" TEXT,
ADD COLUMN "payoutShebaHolder" TEXT,
ADD COLUMN "payoutShebaChangedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "tech_wallet_entry" (
    "id" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "change" INTEGER NOT NULL,
    "reason" "WalletReason" NOT NULL,
    "quoteId" TEXT,
    "payoutId" TEXT,
    "availableAt" TIMESTAMP(3),
    "bankRef" TEXT,
    "actorId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tech_wallet_entry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "tech_payout" (
    "id" TEXT NOT NULL,
    "technicianId" TEXT NOT NULL,
    "amountToman" INTEGER NOT NULL,
    "sheba" TEXT NOT NULL,
    "shebaHolder" TEXT NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'requested',
    "preparedBy" TEXT,
    "approvedBy" TEXT,
    "paidBy" TEXT,
    "bankRef" TEXT,
    "rejectReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tech_payout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tech_wallet_entry_technicianId_idx" ON "tech_wallet_entry"("technicianId");
CREATE INDEX "tech_wallet_entry_quoteId_idx" ON "tech_wallet_entry"("quoteId");
CREATE INDEX "tech_wallet_entry_payoutId_idx" ON "tech_wallet_entry"("payoutId");
CREATE INDEX "tech_payout_technicianId_idx" ON "tech_payout"("technicianId");
CREATE INDEX "tech_payout_status_idx" ON "tech_payout"("status");

ALTER TABLE "tech_wallet_entry" ADD CONSTRAINT "tech_wallet_entry_change_nonzero" CHECK ("change" <> 0);
ALTER TABLE "tech_payout" ADD CONSTRAINT "tech_payout_amount_positive" CHECK ("amountToman" > 0);

-- One open payout per technician
CREATE UNIQUE INDEX "tech_payout_one_open" ON "tech_payout" ("technicianId") WHERE "status" IN ('requested', 'prepared', 'approved');

-- Move the debts: + owed becomes - in the wallet
INSERT INTO "tech_wallet_entry" ("id", "technicianId", "change", "reason", "quoteId", "bankRef", "actorId", "note", "createdAt")
SELECT "id", "technicianId", - "change",
  (CASE "reason" WHEN 'direct_job' THEN 'direct_job_share' ELSE "reason"::text END)::"WalletReason",
  "quoteId", "bankRef", "actorId", "note", "createdAt"
FROM "tech_debt";

DROP TRIGGER "tech_debt_no_update_delete" ON "tech_debt";
DROP TRIGGER "tech_debt_no_truncate" ON "tech_debt";
DROP TABLE "tech_debt";
DROP FUNCTION tech_debt_append_only();
DROP TYPE "DebtReason";

-- tech_wallet_entry is append-only, like ledger_entry
CREATE FUNCTION tech_wallet_entry_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'tech_wallet_entry is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER tech_wallet_entry_no_update_delete
  BEFORE UPDATE OR DELETE ON "tech_wallet_entry"
  FOR EACH ROW EXECUTE FUNCTION tech_wallet_entry_append_only();

CREATE TRIGGER tech_wallet_entry_no_truncate
  BEFORE TRUNCATE ON "tech_wallet_entry"
  FOR EACH STATEMENT EXECUTE FUNCTION tech_wallet_entry_append_only();
