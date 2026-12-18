-- CreateEnum
CREATE TYPE "PlanKind" AS ENUM ('home', 'office');

-- AlterEnum
ALTER TYPE "LotSource" ADD VALUE 'plan';

-- DropIndex
DROP INDEX "free_check_deviceId_key";

-- DropIndex
DROP INDEX "free_check_phone_key";

-- AlterTable
ALTER TABLE "free_check" ADD COLUMN     "byPlan" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "payment" ADD COLUMN     "plan" "PlanKind";

-- AlterTable
ALTER TABLE "service_request" ADD COLUMN     "priority" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "subscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "plan" "PlanKind" NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "paymentId" TEXT NOT NULL,
    "lotId" TEXT NOT NULL,
    "devices" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "devicesChangedAt" TIMESTAMP(3),
    "priorityUsed" INTEGER NOT NULL DEFAULT 0,
    "reminderSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "subscription_paymentId_key" ON "subscription"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_lotId_key" ON "subscription"("lotId");

-- CreateIndex
CREATE INDEX "subscription_userId_endsAt_idx" ON "subscription"("userId", "endsAt");

-- CreateIndex
CREATE INDEX "free_check_phone_idx" ON "free_check"("phone");

-- CreateIndex
CREATE INDEX "free_check_deviceId_idx" ON "free_check"("deviceId");

-- AddForeignKey
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- One normal free check per phone and per device; plan free checks (byPlan) are not limited.
CREATE UNIQUE INDEX "free_check_phone_once" ON "free_check"("phone") WHERE "byPlan" = false;
CREATE UNIQUE INDEX "free_check_device_once" ON "free_check"("deviceId") WHERE "byPlan" = false;

ALTER TABLE "subscription" ADD CONSTRAINT "subscription_period_check" CHECK ("endsAt" > "startsAt");
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_priority_check" CHECK ("priorityUsed" >= 0);
