-- Messages to workers: two new tables; nothing existing is changed.
CREATE TABLE "staff_message" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "code" TEXT,
  "count" INTEGER,
  "rush" TEXT,
  "sms" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" TIMESTAMP(3),
  "smsAt" TIMESTAMP(3),
  "smsTries" INTEGER NOT NULL DEFAULT 0,
  "smsRetryAt" TIMESTAMP(3),
  CONSTRAINT "staff_message_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "staff_message_userId_kind_target_key" ON "staff_message"("userId", "kind", "target");
CREATE INDEX "staff_message_userId_createdAt_idx" ON "staff_message"("userId", "createdAt");
CREATE INDEX "staff_message_createdAt_idx" ON "staff_message"("createdAt");
CREATE INDEX "staff_message_target_idx" ON "staff_message"("target");
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "staff_panel" (
  "userId" TEXT NOT NULL,
  "lastSeenAt" TIMESTAMP(3),
  "lastSmsAt" TIMESTAMP(3),
  "lastUrgentSmsAt" TIMESTAMP(3),
  "lastOfficeSmsAt" TIMESTAMP(3),
  CONSTRAINT "staff_panel_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "staff_panel" ADD CONSTRAINT "staff_panel_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
