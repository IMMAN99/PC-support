-- One account, step 2 (claude/Poshtiban_PC_One_Account_Step2_Plan.md): what a sign-in proved, unfinished sign-ins, in-person codes. Only adds things.
ALTER TABLE "session" ADD COLUMN "proofs" TEXT NOT NULL DEFAULT '';
ALTER TABLE "user" ADD COLUMN "smsSecondStep" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "lastResetWay" TEXT;

CREATE TABLE "sign_in_try" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "userId" TEXT,
    "proofs" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "sign_in_try_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "sign_in_try_expiresAt_idx" ON "sign_in_try"("expiresAt");

CREATE TABLE "account_recovery" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "byId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    CONSTRAINT "account_recovery_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "account_recovery_userId_idx" ON "account_recovery"("userId");
ALTER TABLE "account_recovery" ADD CONSTRAINT "account_recovery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
