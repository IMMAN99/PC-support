-- Office reservations: new empty columns and one index; no existing value is changed.
ALTER TABLE "service_request"
  ADD COLUMN "preferredDay" DATE,
  ADD COLUMN "remindedDay" DATE,
  ADD COLUMN "closureAt" TIMESTAMP(3),
  ADD COLUMN "lostDay" DATE,
  ADD COLUMN "lostSmsFailed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "customerMoves" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "service_request_appointmentAt_idx" ON "service_request"("appointmentAt");
