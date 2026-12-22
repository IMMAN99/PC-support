-- Money project 5: urgent option (claude/Poshtiban_PC_Urgent_Design.md)
ALTER TYPE "QuoteKind" ADD VALUE 'urgent_fee';

ALTER TABLE "service_request" ADD COLUMN "urgent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "urgentUntil" TIMESTAMP(3);

CREATE INDEX "service_request_urgentUntil_idx" ON "service_request"("urgentUntil");
