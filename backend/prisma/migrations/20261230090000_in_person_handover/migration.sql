-- Services part 3 (claude/Poshtiban_PC_Services_In_Person_Design.md §7): a technician hands an online request over to in-person service.
-- Only adds: a status while the customer chooses, and the fields of the handover. The new value is not used in this migration (PostgreSQL forbids that).
ALTER TYPE "RequestStatus" ADD VALUE 'awaiting_choice';

ALTER TABLE "service_request"
  ADD COLUMN "handoverText" TEXT,
  ADD COLUMN "handoverNote" TEXT,
  ADD COLUMN "handedOverById" TEXT,
  ADD COLUMN "handedOverAt" TIMESTAMP(3),
  ADD COLUMN "choiceRemindedAt" TIMESTAMP(3),
  ADD COLUMN "choiceNote" TEXT,
  ADD COLUMN "neighbourhood" TEXT,
  ADD COLUMN "homeOfferedAt" TIMESTAMP(3);
