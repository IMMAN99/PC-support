import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createAdmin, prisma, PASSWORD, resetUsers } from "./helpers.js";

const MIGRATION = new URL("../../prisma/migrations/20261210090000_policy_engine/migration.sql", import.meta.url);

describe("policy schema: staff role grants", () => {
  before(resetUsers);
  after(() => prisma.$disconnect());

  it("every admin has an md grant after migration (backfill step)", async () => {
    // An admin made before this feature: a bare user row with role admin and no grant.
    const id = randomUUID();
    await prisma.user.create({ data: { id, name: "Old Admin", email: `old-${id}@example.test`, role: "admin" } });
    const backfill = readFileSync(MIGRATION, "utf8").split(/^-- backfill.*$/m)[1];
    assert.ok(backfill, "migration has a -- backfill section");
    await prisma.$executeRawUnsafe(backfill);
    await prisma.$executeRawUnsafe(backfill); // re-running adds nothing
    const grants = await prisma.staffRoleGrant.findMany({ where: { userId: id } });
    assert.deepEqual(grants.map((g) => [g.role, g.cityId, g.grantedBy, g.reason]), [["md", null, "migration", "legacy admin"]]);
  });

  it("createAdmin also writes an md grant", async () => {
    const id = await createAdmin(`new-${randomUUID()}@example.test`, "New Admin", PASSWORD);
    const grants = await prisma.staffRoleGrant.findMany({ where: { userId: id } });
    assert.deepEqual(grants.map((g) => [g.role, g.grantedBy]), [["md", "cli"]]);
  });

  it("a role is granted at most once per user and city (null city included)", async () => {
    const id = await createAdmin(`dup-${randomUUID()}@example.test`, "Dup Admin", PASSWORD);
    await assert.rejects(prisma.staffRoleGrant.create({ data: { userId: id, role: "md", grantedBy: "x", reason: "dup" } }));
  });

  it("settings store a JSON value by key", async () => {
    await prisma.setting.deleteMany();
    await prisma.setting.create({ data: { key: "stage", value: 0, updatedBy: "test" } });
    assert.equal((await prisma.setting.findUniqueOrThrow({ where: { key: "stage" } })).value, 0);
  });
});
