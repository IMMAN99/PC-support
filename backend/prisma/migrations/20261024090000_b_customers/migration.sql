-- AlterTable
ALTER TABLE "request_event" ADD COLUMN     "byCustomer" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "service_request" ADD COLUMN     "customerId" TEXT;

-- CreateTable
CREATE TABLE "customer_profile" (
    "userId" TEXT NOT NULL,
    "contactMethod" TEXT,
    "address" TEXT,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_profile_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "customer_device" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "os" TEXT,
    "tool" TEXT NOT NULL,
    "remoteId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_device_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_device_userId_idx" ON "customer_device"("userId");

-- CreateIndex
CREATE INDEX "service_request_customerId_idx" ON "service_request"("customerId");

-- AddForeignKey
ALTER TABLE "service_request" ADD CONSTRAINT "service_request_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_profile" ADD CONSTRAINT "customer_profile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_device" ADD CONSTRAINT "customer_device_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

