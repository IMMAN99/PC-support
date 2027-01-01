-- The website's sign-in a fuller portal sign-in went on from (src/auth/linked.ts). Empty for every sign-in from before.
ALTER TABLE "session" ADD COLUMN "fromSessionId" TEXT;
CREATE INDEX "session_fromSessionId_idx" ON "session"("fromSessionId");
