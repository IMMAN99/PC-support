import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { listOwners, setOwner } from "../src/cli/owner.js";
import { loadPerson } from "../src/policy/load.js";
import { customerAgent, makeApp, prisma, resetAll } from "./helpers.js";
import { staff } from "./money-helpers.js";

describe("owner accounts (server command)", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); });
  after(async () => { await app.close(); await prisma.$disconnect(); });

  it("adds an owner by email or username, and a third one too", async () => {
    const ids: string[] = [];
    for (const n of [1, 2, 3]) {
      const s = await staff(app, `ow-${n}@example.test`, n === 1 ? ["md"] : []);
      if (n === 2) await prisma.user.update({ where: { id: s.id }, data: { username: "ow_two", displayUsername: "ow_two" } });
      assert.equal(await setOwner(n === 2 ? "OW_two" : `OW-${n}@example.test`, true), s.id);
      ids.push(s.id);
    }
    assert.deepEqual((await listOwners()).map((o) => o.id).sort(), [...ids].sort());
    for (const id of ids) {
      assert.equal((await loadPerson(id)).owner, true);
      assert.equal(await prisma.staffRoleGrant.count({ where: { userId: id, role: "md" } }), 1, "the admin role once");
    }
    await setOwner("ow-1@example.test", true); // again: nothing doubles
    assert.equal(await prisma.staffRoleGrant.count({ where: { userId: ids[0], role: "md" } }), 1);
  });

  it("refuses an account that isn't ready", async () => {
    const c = await customerAgent(app);
    await assert.rejects(setOwner(`${c.phone}@customer.invalid`, true), /staff account/);
    await assert.rejects(setOwner("nobody@example.test", true), /No account/);
    const s = await staff(app, "ow-notready@example.test", ["md"]);
    const set = (data: object) => prisma.user.update({ where: { id: s.id }, data });
    await set({ twoFactorEnabled: false });
    await assert.rejects(setOwner("ow-notready@example.test", true), /authenticator/);
    await set({ twoFactorEnabled: true, phoneNumberVerified: false });
    await assert.rejects(setOwner("ow-notready@example.test", true), /mobile/);
    await set({ phoneNumberVerified: true, banned: true });
    await assert.rejects(setOwner("ow-notready@example.test", true), /blocked/);
    assert.equal((await loadPerson(s.id)).owner, false);
  });

  it("removing keeps the admin role and is recorded", async () => {
    const id = await setOwner("ow-3@example.test", false);
    const p = await loadPerson(id);
    assert.equal(p.owner, false);
    assert.deepEqual(p.roles, ["md"]);
    const rows = await prisma.auditLog.findMany({ where: { target: id, action: { in: ["owner.added", "owner.removed"] } }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(rows.map((r) => [r.action, r.actorId, r.details]), [["owner.added", null, { via: "cli" }], ["owner.removed", null, { via: "cli" }]]);
  });

  it("a blocked owner counts as no owner, and no answer shows the new columns", async () => {
    const s = await staff(app, "ow-4@example.test", ["md"]);
    await setOwner("ow-4@example.test", true);
    assert.equal((await s.agent.get("/api/me")).body.isOwner, true);
    const list: { id: string; isOwner: boolean; isAdmin: boolean; staffRoles?: unknown }[] = (await s.agent.get("/api/admin/admins")).body, row = list.find((x) => x.id === s.id)!;
    assert.deepEqual([row.isOwner, row.isAdmin, row.staffRoles], [true, true, undefined]);
    assert.equal((await s.agent.get("/api/admin/staff")).body.find((x: { userId: string }) => x.userId === s.id).isOwner, true);
    for (const path of ["/api/me", "/api/auth/get-session"]) assert.doesNotMatch(JSON.stringify((await s.agent.get(path)).body), /ownerSkipCode/);
    await prisma.user.update({ where: { id: s.id }, data: { banned: true } });
    assert.equal((await loadPerson(s.id)).owner, false);
  });
});
