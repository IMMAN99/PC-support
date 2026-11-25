import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, createAdmin, customerAgent, lastOutbox, makeApp, nextMobile, ORIGIN, PASSWORD, prisma, resetAll, signUpTechnician, verifyContact, type Agent } from "./helpers.js";
import { eraseOldAuditIps } from "../src/retention/retention.js";

const DAY = 86_400_000;
const NO_CONTACT = (details: unknown) => {
  const s = JSON.stringify(details);
  assert.doesNotMatch(s, /[^*\s"]+@[^*]/, s);
  assert.doesNotMatch(s, /09\d{9}/, s);
};

describe("audit log retention: IP removal and contact masking", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(resetAll);

  const post = (agent: Agent, path: string, body: object) => agent.post(`/api/auth${path}`).set("Origin", ORIGIN).send(body);

  it("mask_trigger_formats", async () => {
    const row = await prisma.auditLog.create({ data: { action: "test.mask", target: "t-mask", details: {
      from: "ali.reza@example.com", to: "09123456789", plus: "+989123456789", bare: "989123456789", fa: "۰۹۱۲۳۴۵۶۷۸۹",
      nested: { e: "x@y.co" }, list: ["09121112222"], id: "a09123456789b", long: "091234567890", n: 3 } } });
    const d = (await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).details as Record<string, any>;
    assert.equal(d.from, "a***@example.com");
    assert.equal(d.to, "0912***6789");
    assert.equal(d.plus, "+989***6789");
    assert.equal(d.bare, "9891***6789");
    assert.equal(d.fa, "۰۹۱۲***۶۷۸۹");
    assert.equal(d.nested.e, "x***@y.co");
    assert.deepEqual(d.list, ["0912***2222"]);
    assert.equal(d.id, "a09123456789b"); // glued to letters: an id, not a number
    assert.equal(d.long, "091234567890"); // 12 digits starting 09: not a mobile
    assert.equal(d.n, 3);
    assert.equal(row.action, "test.mask");
    assert.equal(row.target, "t-mask");
  });

  it("mask_json_number_untouched", async () => {
    const row = await prisma.auditLog.create({ data: { action: "test.num", details: { n: 989123456789, m: 9123456789, ok: true, nil: null } } });
    assert.deepEqual((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).details, { n: 989123456789, m: 9123456789, ok: true, nil: null });
  });

  it("mask_after_escape", async () => {
    const row = await prisma.auditLog.create({ data: { action: "test.esc", details: { a: "call\n09123456789", b: "a\t09123456789", c: "x\r+989123456789" } } });
    assert.deepEqual((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).details, { a: "call\n0912***6789", b: "a\t0912***6789", c: "x\r+989***6789" });
  });

  it("mask_in_array_and_keys_untouched", async () => {
    const row = await prisma.auditLog.create({ data: { action: "test.arr", details: { list: ["x@y.co", { deep: ["09121112222"] }], "k@y.co": "v", empty: {}, none: [] } } });
    assert.deepEqual((await prisma.auditLog.findUniqueOrThrow({ where: { id: row.id } })).details,
      { list: ["x***@y.co", { deep: ["0912***2222"] }], "k@y.co": "v", empty: {}, none: [] });
  });

  it("mask_trigger_raw_sql", async () => {
    const id = `raw-${Date.now()}`;
    await prisma.$executeRaw`INSERT INTO "audit_log" (id, action, details) VALUES (${id}, 'test.raw', ${JSON.stringify({ m: "09121234567", e: "bob@site.org" })}::jsonb)`;
    const row = await prisma.auditLog.findUniqueOrThrow({ where: { id } });
    assert.deepEqual(row.details, { m: "0912***4567", e: "b***@site.org" });
  });

  it("email_change_audit_masked", async () => {
    const email = "mask.t1@example.test";
    const agent = await signUpTechnician(app, email);
    await verifyContact(agent, email);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const newEmail = "mask.new@test.example";
    assert.equal((await post(agent, "/email-otp/request-email-change", { newEmail })).status, 200);
    const otp = (await lastOutbox(newEmail, "email")).body.match(/\d{6}/)![0];
    assert.equal((await post(agent, "/email-otp/change-email", { newEmail, otp })).status, 200);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.email_changed", actorId: user.id } });
    NO_CONTACT(audit.details);
    assert.deepEqual(audit.details, { from: "m***@example.test", to: "m***@test.example" });
  });

  it("mobile_conflict_audit_masked", async () => {
    const email = "mask.t2@example.test";
    const agent = await signUpTechnician(app, email);
    const c = await customerAgent(app);
    assert.equal((await post(agent, "/phone-number/send-otp", { phoneNumber: c.phone })).status, 200);
    const code = (await lastOutbox(c.phone, "sms")).body;
    assert.equal((await post(agent, "/phone-number/verify", { phoneNumber: c.phone, code, updatePhoneNumber: true })).body.code, "MOBILE_TAKEN");
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "account.mobile_conflict", actorId: user.id } });
    NO_CONTACT(audit.details);
    assert.deepEqual(audit.details, { phoneNumber: `${c.phone.slice(0, 4)}***${c.phone.slice(-4)}`, ownerId: c.userId });
  });

  it("admin_created_audit_masked", async () => {
    const id = await createAdmin("mask.admin@example.test", "Admin", PASSWORD);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "admin.created", target: id } });
    NO_CONTACT(audit.details);
    assert.deepEqual(audit.details, { via: "cli", email: "m***@example.test" });
  });

  it("ip_erased_after_6_months", async () => {
    const mk = (days: number) => prisma.auditLog.create({ data: { action: "test.ip", target: `ip-${days}`, ip: "203.0.113.9", createdAt: new Date(Date.now() - days * DAY) } });
    const [old, recent] = [await mk(184), await mk(182)];
    const before = await prisma.auditLog.count();
    assert.ok((await eraseOldAuditIps()) >= 1);
    assert.equal((await prisma.auditLog.findUniqueOrThrow({ where: { id: old.id } })).ip, null);
    assert.equal((await prisma.auditLog.findUniqueOrThrow({ where: { id: recent.id } })).ip, "203.0.113.9");
    assert.equal(await prisma.auditLog.count(), before);
    assert.equal(await eraseOldAuditIps(), 0); // second run: nothing left to clear
  });

  describe("trigger", () => {
    let ipRow: string;
    let nullRow: string;
    beforeEach(async () => {
      ipRow = (await prisma.auditLog.create({ data: { action: "test.trg", ip: "198.51.100.1" } })).id;
      nullRow = (await prisma.auditLog.create({ data: { action: "test.trg" } })).id;
    });

    it("trigger_refuses_other_updates", async () => {
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET action = 'x' WHERE id = ${ipRow}`, /append-only/);
      await assert.rejects(prisma.$executeRaw`DELETE FROM "audit_log" WHERE id = ${ipRow}`, /append-only/);
      await assert.rejects(prisma.$executeRawUnsafe('TRUNCATE "audit_log"'), /append-only/);
    });
    it("trigger_refuses_ip_plus_other_change", async () => {
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET ip = NULL, action = 'x' WHERE id = ${ipRow}`, /append-only/);
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET ip = NULL, details = '{"a":1}'::jsonb WHERE id = ${ipRow}`, /append-only/);
    });
    it("trigger_refuses_ip_null_noop", async () => {
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET ip = NULL WHERE id = ${nullRow}`, /append-only/);
    });
    it("trigger_refuses_ip_to_value", async () => {
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET ip = '1.2.3.4' WHERE id = ${nullRow}`, /append-only/);
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET ip = '1.2.3.4' WHERE id = ${ipRow}`, /append-only/);
    });
    it("trigger_allows_clearing_ip", async () => {
      assert.equal(await prisma.$executeRaw`UPDATE "audit_log" SET ip = NULL WHERE id = ${ipRow}`, 1);
    });
  });

  it("masked_rows_still_searchable_by_action", async () => {
    const { agent } = await adminWithTotp(app);
    const email = "mask.t3@example.test";
    const t = await signUpTechnician(app, email);
    await verifyContact(t, email);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    await prisma.auditLog.create({ data: { action: "account.email_changed", actorId: user.id, target: user.id, details: { from: "person@example.com", to: "09123456789" } } });
    const res = await agent.post("/api/admin/audit/search").set("Origin", ORIGIN).send({ person: user.id, action: "account.email_changed" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const hit = res.body.items.find((i: { actorId: string }) => i.actorId === user.id);
    assert.ok(hit);
    assert.deepEqual(hit.details, { from: "p***@example.com", to: "0912***6789" });
  });
});
