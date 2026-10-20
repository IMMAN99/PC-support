-- CreateEnum
CREATE TYPE "RequestType" AS ENUM ('remote', 'onsite');

-- CreateEnum
CREATE TYPE "RequestStatus" AS ENUM ('new', 'assigned', 'in_progress', 'waiting_customer', 'escalated', 'appointment_scheduled', 'resolved', 'cancelled');

-- CreateTable
CREATE TABLE "service_request" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" "RequestType" NOT NULL,
    "status" "RequestStatus" NOT NULL DEFAULT 'new',
    "category" TEXT NOT NULL,
    "os" TEXT,
    "tool" TEXT,
    "description" TEXT NOT NULL,
    "customerName" TEXT,
    "customerPhone" TEXT,
    "contactMethod" TEXT,
    "consentRemote" BOOLEAN NOT NULL DEFAULT false,
    "preferredDate" TEXT,
    "preferredSlot" TEXT,
    "visitChoice" TEXT,
    "address" TEXT,
    "assigneeId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "waitingSince" TIMESTAMP(3),
    "escalationNote" TEXT,
    "appointmentKind" TEXT,
    "appointmentAt" TIMESTAMP(3),
    "appointmentNote" TEXT,
    "publicNote" TEXT,
    "closingNote" TEXT,
    "closedAt" TIMESTAMP(3),
    "personalDataErasedAt" TIMESTAMP(3),
    "isSample" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "request_event" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "actorId" TEXT,
    "fromStatus" "RequestStatus",
    "toStatus" "RequestStatus" NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "request_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_request_code_key" ON "service_request"("code");

-- CreateIndex
CREATE INDEX "service_request_status_createdAt_idx" ON "service_request"("status", "createdAt");

-- CreateIndex
CREATE INDEX "service_request_assigneeId_idx" ON "service_request"("assigneeId");

-- CreateIndex
CREATE INDEX "request_event_requestId_idx" ON "request_event"("requestId");

-- AddForeignKey
ALTER TABLE "request_event" ADD CONSTRAINT "request_event_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "service_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A-25: one active request per technician, enforced by the database (no race can create a second one).
CREATE UNIQUE INDEX "service_request_one_active_per_assignee"
  ON "service_request" ("assigneeId")
  WHERE "status" IN ('assigned', 'in_progress', 'waiting_customer');
