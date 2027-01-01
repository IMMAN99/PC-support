-- Messages to customers about prices. Only adds: when the customer last had the request's page open; when they were told of a price,
-- reminded of it, and told that a technician took the request.
ALTER TABLE "service_request"
  ADD COLUMN "customerSeenAt" TIMESTAMP(3),
  ADD COLUMN "priceSmsAt" TIMESTAMP(3),
  ADD COLUMN "priceRemindedAt" TIMESTAMP(3),
  ADD COLUMN "takenSmsAt" TIMESTAMP(3);
