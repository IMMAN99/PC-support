-- Messages to customers about prices. Only adds: when the customer last had the request's page open; when they were told of a price,
-- reminded of it, and told that a technician took the request; when one of these was refused (the same moment as its own mark), for one more try.
ALTER TABLE "service_request"
  ADD COLUMN "customerSeenAt" TIMESTAMP(3),
  ADD COLUMN "priceSmsAt" TIMESTAMP(3),
  ADD COLUMN "priceRemindedAt" TIMESTAMP(3),
  ADD COLUMN "takenSmsAt" TIMESTAMP(3),
  ADD COLUMN "smsFailedAt" TIMESTAMP(3);

-- Prices sent and requests taken before this release count as seen and reminded, so the first round doesn't write to everybody at once.
UPDATE "service_request" r SET "customerSeenAt" = now() AT TIME ZONE 'utc', "priceRemindedAt" = now() AT TIME ZONE 'utc'
  WHERE r.status::text IN ('assigned', 'in_progress', 'waiting_customer', 'appointment_scheduled');
