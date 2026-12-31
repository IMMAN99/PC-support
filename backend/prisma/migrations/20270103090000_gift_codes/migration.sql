-- Gift codes: extra credits when buying (claude/Poshtiban_PC_Discount_Codes_Design.md). Only adds.
CREATE TABLE "gift_code" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "percent" INTEGER NOT NULL,
    "maxGift" INTEGER NOT NULL,
    "minCredits" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "maxUses" INTEGER NOT NULL,
    "madeBy" TEXT NOT NULL,
    "madeAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedBy" TEXT,
    "startedAt" TIMESTAMP(3),
    "stoppedBy" TEXT,
    "stoppedAt" TIMESTAMP(3),

    CONSTRAINT "gift_code_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "gift_code_ranges" CHECK ("code" ~ '^[A-Z0-9]{4,20}$' AND "percent" BETWEEN 1 AND 25 AND "maxGift" BETWEEN 1 AND 300
      AND "minCredits" BETWEEN 30 AND 3000 AND "maxUses" BETWEEN 1 AND 10000 AND "endsAt" > "startsAt")
);

CREATE UNIQUE INDEX "gift_code_code_key" ON "gift_code"("code");

ALTER TABLE "payment" ADD COLUMN "giftCodeId" TEXT, ADD COLUMN "giftCredits" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "phoneKey" TEXT;
ALTER TABLE "payment" ADD CONSTRAINT "payment_giftCodeId_fkey" FOREIGN KEY ("giftCodeId") REFERENCES "gift_code"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "payment_giftCodeId_status_idx" ON "payment"("giftCodeId", "status");
CREATE INDEX "payment_phoneKey_idx" ON "payment"("phoneKey");
-- one gift per code and mobile number, whatever the code around it does
CREATE UNIQUE INDEX "payment_one_gift_per_number" ON "payment"("giftCodeId", "phoneKey") WHERE "status" = 'paid' AND "giftCredits" > 0;

ALTER TABLE "credit_lot" ADD COLUMN "giftPaymentId" TEXT;
CREATE UNIQUE INDEX "credit_lot_giftPaymentId_key" ON "credit_lot"("giftPaymentId");
