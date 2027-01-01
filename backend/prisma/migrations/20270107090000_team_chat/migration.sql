-- The chat between the office and each technician (src/team/chat.ts). Two new tables; nothing existing is changed.
CREATE TABLE "team_message" (
  "id" SERIAL NOT NULL,
  "technicianId" TEXT NOT NULL,
  "authorId" TEXT,
  "fromOffice" BOOLEAN NOT NULL,
  "body" TEXT NOT NULL,
  "requestId" TEXT,
  "clientKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "seenAt" TIMESTAMP(3),
  CONSTRAINT "team_message_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "team_message_technicianId_authorId_clientKey_key" ON "team_message"("technicianId", "authorId", "clientKey");
CREATE INDEX "team_message_technicianId_id_idx" ON "team_message"("technicianId", "id");
CREATE INDEX "team_message_authorId_createdAt_idx" ON "team_message"("authorId", "createdAt");
CREATE INDEX "team_message_requestId_idx" ON "team_message"("requestId");
CREATE INDEX "team_message_createdAt_idx" ON "team_message"("createdAt");
ALTER TABLE "team_message" ADD CONSTRAINT "team_message_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "team_message" ADD CONSTRAINT "team_message_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "team_message" ADD CONSTRAINT "team_message_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "service_request"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "team_thread" (
  "technicianId" TEXT NOT NULL,
  "technicianOpenAt" TIMESTAMP(3),
  "officeOpenAt" TIMESTAMP(3),
  CONSTRAINT "team_thread_pkey" PRIMARY KEY ("technicianId")
);
ALTER TABLE "team_thread" ADD CONSTRAINT "team_thread_technicianId_fkey" FOREIGN KEY ("technicianId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
