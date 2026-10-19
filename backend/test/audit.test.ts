import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, createAdmin, makeApp, prisma, resetAll as resetUsers, signIn } from "./helpers.js";

describe("audit log", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(resetUsers);

  it("records admin creation, sign-in (with IP) and audit viewing", async () => {
    const since = new Date();
    const id = await createAdmin("au1@example.test", "Admin", "correct-horse-battery-staple");
    const { agent } = await adminWithTotp(app, "au2@example.test");
    await signIn(app, "au1@example.test");
    const list = await agent.get("/api/admin/audit");
    assert.equal(list.status, 200);
    const rows = await prisma.auditLog.findMany({ where: { createdAt: { gte: since } } });
    const actions = rows.map((r) => r.action);
    assert.ok(rows.some((r) => r.action === "admin.created" && r.target === id));
    assert.ok(rows.some((r) => r.action === "auth.sign_in" && r.ip), `sign-in with IP: ${JSON.stringify(rows)}`);
    assert.ok(actions.includes("audit.viewed"));
  });

  it("is append-only in the database (update, delete, truncate fail)", async () => {
    await createAdmin("au3@example.test", "Admin", "correct-horse-battery-staple");
    const row = await prisma.auditLog.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    await assert.rejects(prisma.auditLog.update({ where: { id: row.id }, data: { action: "tampered" } }), /append-only/);
    await assert.rejects(prisma.auditLog.delete({ where: { id: row.id } }), /append-only/);
    await assert.rejects(prisma.$executeRawUnsafe('TRUNCATE "audit_log"'), /append-only/);
  });
});
