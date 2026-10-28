-- A retried website submit returns the same request (L4)
ALTER TABLE "service_request" ADD COLUMN "clientKey" TEXT;
CREATE UNIQUE INDEX "service_request_customerId_clientKey_key" ON "service_request"("customerId", "clientKey");
