-- Services, part 2 (claude/Poshtiban_PC_Services_Part2_Plan.md): several services on one request, each its own price line.
ALTER TABLE "quote" ADD COLUMN "quantity" INTEGER NOT NULL DEFAULT 1, ADD COLUMN "byCustomer" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "agreed" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "toldAt" TIMESTAMP(3);
-- finished before this change: their 48 hours keep running from the day they were finished
UPDATE "quote" SET "toldAt" = "doneAt" WHERE "status" IN ('done', 'charged') AND "doneAt" IS NOT NULL;
-- one live visit cost and one live urgent fee per request, as before; for services, the same one only once at a time
DROP INDEX "quote_one_live_per_request_kind";
CREATE UNIQUE INDEX "quote_one_live_fee" ON "quote" ("requestId", "kind") WHERE "kind" <> 'job' AND "status" IN ('sent', 'accepted', 'done');
CREATE UNIQUE INDEX "quote_one_live_service" ON "quote" ("requestId", "priceItemId") WHERE "kind" = 'job' AND "status" IN ('asked', 'sent', 'accepted');
-- a service without a fixed price has 0 credits until the technician writes the amount
ALTER TABLE "quote" DROP CONSTRAINT "quote_credits_valid";
ALTER TABLE "quote" ADD CONSTRAINT "quote_credits_valid" CHECK ("credits" >= 0 AND "offPercent" BETWEEN 0 AND 100 AND "quantity" BETWEEN 1 AND 20
  AND ("listCredits" > 0 OR ("listCredits" = 0 AND "status" IN ('asked', 'cancelled'))));
