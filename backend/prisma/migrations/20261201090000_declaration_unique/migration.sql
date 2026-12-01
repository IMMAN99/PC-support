-- One acceptance row per user, policy key and version (audit C-11). Existing duplicates go first (earliest kept).
DELETE FROM "declaration_acceptance" d
USING "declaration_acceptance" e
WHERE d."userId" = e."userId" AND d."key" = e."key" AND d."version" = e."version"
  AND (d."acceptedAt" > e."acceptedAt" OR (d."acceptedAt" = e."acceptedAt" AND d."id" > e."id"));

-- CreateIndex
CREATE UNIQUE INDEX "declaration_acceptance_userId_key_version_key" ON "declaration_acceptance"("userId", "key", "version");
