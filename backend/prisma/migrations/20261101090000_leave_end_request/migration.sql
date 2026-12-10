-- CreateEnum
CREATE TYPE "LeaveEndDecision" AS ENUM ('approved', 'rejected');

-- AlterTable
ALTER TABLE "leave_request" ADD COLUMN     "endDecidedAt" TIMESTAMP(3),
ADD COLUMN     "endDecidedBy" TEXT,
ADD COLUMN     "endDecision" "LeaveEndDecision",
ADD COLUMN     "endDecisionReason" TEXT,
ADD COLUMN     "endRequestReason" TEXT,
ADD COLUMN     "endRequestedAt" TIMESTAMP(3),
ADD COLUMN     "endedAt" TIMESTAMP(3);

