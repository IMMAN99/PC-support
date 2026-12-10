-- Policy engine: staff role grants and company settings.
CREATE TABLE "staff_role_grant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "cityId" TEXT,
    "grantedBy" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT NOT NULL,
    CONSTRAINT "staff_role_grant_pkey" PRIMARY KEY ("id")
);

-- One grant per user, role and city; two partial indexes so a role with no city is also unique (works on any PostgreSQL).
CREATE UNIQUE INDEX "staff_role_grant_user_role_city_key" ON "staff_role_grant"("userId", "role", "cityId") WHERE "cityId" IS NOT NULL;
CREATE UNIQUE INDEX "staff_role_grant_user_role_nocity_key" ON "staff_role_grant"("userId", "role") WHERE "cityId" IS NULL;

ALTER TABLE "staff_role_grant" ADD CONSTRAINT "staff_role_grant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "setting_pkey" PRIMARY KEY ("key")
);

-- backfill: every existing admin gets the md role, so behaviour is unchanged on day one. Safe to re-run.
INSERT INTO "staff_role_grant" ("id", "userId", "role", "cityId", "grantedBy", "reason")
SELECT gen_random_uuid()::text, u."id", 'md', NULL, 'migration', 'legacy admin'
FROM "user" u
WHERE u."role" = 'admin'
ON CONFLICT DO NOTHING;
