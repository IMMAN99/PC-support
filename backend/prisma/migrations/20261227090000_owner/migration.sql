-- One account, step 1: owner accounts (set only by `npm run owner`), and a keyed hash of the last app code an owner used to skip a safety rule.
ALTER TABLE "user" ADD COLUMN "isOwner" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "ownerSkipCode" TEXT;
