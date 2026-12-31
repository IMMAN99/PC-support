import "./env.js";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, createAdmin, customerAgent, lastOutbox, makeApp, nextMobile, ORIGIN, PASSWORD, prisma, resetAll, signUpTechnician, oldApplicant, type Agent, withHumanCheck } from "./helpers.js";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/config.js";
import { claim } from "../src/requests/moves.js";
import { OPEN } from "../src/requests/rules.js";
import { runDaily } from "../src/retention/daily.js";
import { eraseAbandonedApplications, eraseInactiveCustomers, eraseOldAuditDetails, eraseOldAuditIps, eraseOldRequests, eraseStaleApplicants, pruneExpiredAuth, runRetention, sweepOrphanFiles } from "../src/retention/retention.js";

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

  const post = (agent: Agent, path: string, body: object) => withHumanCheck(agent.post(`/api/auth${path}`)).set("Origin", ORIGIN).send(body);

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

  it("details_cleared_after_12_months_row_stays (audit F-05)", async () => {
    const old = await prisma.auditLog.create({ data: { action: "test.old", target: "t-old", details: { from: "a", to: "b" }, ip: "198.51.100.7", createdAt: new Date(Date.now() - 366 * DAY) } });
    const recent = await prisma.auditLog.create({ data: { action: "test.recent", details: { x: 1 } } });
    assert.ok(await eraseOldAuditDetails() >= 1);
    const now = await prisma.auditLog.findUniqueOrThrow({ where: { id: old.id } });
    assert.deepEqual(now.details, {});
    assert.equal(now.action, "test.old");
    assert.equal(now.ip, "198.51.100.7", "the IP has its own 6-month rule");
    assert.deepEqual((await prisma.auditLog.findUniqueOrThrow({ where: { id: recent.id } })).details, { x: 1 });
    assert.equal(await eraseOldAuditDetails(), 0);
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
    it("trigger_allows_clearing_details_only_to_empty (audit F-05)", async () => {
      const id = (await prisma.auditLog.create({ data: { action: "test.trg", details: { a: 1 } } })).id;
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET details = '{"b":2}'::jsonb WHERE id = ${id}`, /append-only/);
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET details = '{}'::jsonb, action = 'x' WHERE id = ${id}`, /append-only/);
      assert.equal(await prisma.$executeRaw`UPDATE "audit_log" SET details = '{}'::jsonb WHERE id = ${id}`, 1);
      await assert.rejects(prisma.$executeRaw`UPDATE "audit_log" SET details = '{}'::jsonb WHERE id = ${id}`, /append-only/); // no-op still refused
    });
    it("trigger_allows_clearing_ip", async () => {
      assert.equal(await prisma.$executeRaw`UPDATE "audit_log" SET ip = NULL WHERE id = ${ipRow}`, 1);
    });
  });

  it("masked_rows_still_searchable_by_action", async () => {
    const { agent } = await adminWithTotp(app);
    const email = "mask.t3@example.test";
    const t = await signUpTechnician(app, email);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    await prisma.auditLog.create({ data: { action: "account.email_changed", actorId: user.id, target: user.id, details: { from: "person@example.com", to: "09123456789" } } });
    const res = await agent.post("/api/admin/audit/search").set("Origin", ORIGIN).send({ person: user.id, action: "account.email_changed" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const hit = res.body.items.find((i: { actorId: string }) => i.actorId === user.id);
    assert.ok(hit);
    assert.deepEqual(hit.details, { from: "p***@example.com", to: "0912***6789" });
  });
});

describe("retention: abandoned applications, deleted customers' open requests, expired auth", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); await prisma.serviceRequest.deleteMany(); });

  const ago = (d: number, from = new Date()) => new Date(from.getTime() - d * DAY);
  let seq = 0;

  /** A technician application in `status` with one stored document; app and document dated `days` ago. */
  async function applicant(status: "draft" | "submitted" | "under_review" | "approved" | "contact_unverified" | "info_requested", days: number, docDays = days, make: typeof signUpTechnician | typeof oldApplicant = signUpTechnician) {
    const email = `ab${++seq}.${Date.now()}@example.test`;
    await make(app, email);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const storedName = `ab-${user.id}.bin`;
    writeFileSync(join(config.storageDir, storedName), "x");
    const doc = await prisma.technicianDocument.create({ data: { userId: user.id, type: "national_id", storedName, originalName: "a.png", mimeType: "image/png", size: 1, createdAt: ago(docDays) } });
    await prisma.technicianApplication.update({ where: { userId: user.id }, data: { status, updatedAt: ago(days) } });
    return { user, doc, storedName };
  }

  it("abandoned_draft_after_90_days", async () => {
    const a = await applicant("draft", 91);
    assert.equal(await eraseAbandonedApplications(), 1);
    assert.equal(existsSync(join(config.storageDir, a.storedName)), false);
    assert.ok((await prisma.technicianDocument.findUniqueOrThrow({ where: { id: a.doc.id } })).deletedAt);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "document.deleted", target: a.doc.id } });
    assert.equal((audit.details as any).by, "retention");
    assert.equal((audit.details as any).status, "draft");
    assert.ok(await prisma.user.findUnique({ where: { id: a.user.id } }));
  });

  it("retention_skips_applications_without_live_documents (C-19)", async () => {
    const a = await applicant("draft", 91);
    await prisma.technicianApplication.update({ where: { userId: a.user.id }, data: { status: "rejected", decidedAt: ago(100) } });
    assert.equal(await runRetention(), 1);
    assert.equal(await runRetention(), 0, "documents already deleted: nothing left to do");
  });

  it("rejected_applicant_without_live_documents_still_gets_open_change_request_closed (C-19)", async () => {
    const a = await applicant("draft", 91);
    await prisma.technicianApplication.update({ where: { userId: a.user.id }, data: { status: "rejected", decidedAt: ago(100) } });
    await prisma.technicianDocument.update({ where: { id: a.doc.id }, data: { deletedAt: new Date() } });
    const storedName = `cr2-${a.user.id}.bin`;
    writeFileSync(join(config.storageDir, storedName), "x");
    const cr = await prisma.changeRequest.create({ data: { userId: a.user.id, subject: "id_selfie", note: "x", storedName } });
    await runRetention();
    assert.equal((await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } })).status, "withdrawn");
    assert.equal(existsSync(join(config.storageDir, storedName)), false);
  });

  it("abandoned_only_in_three_statuses", async () => {
    for (const st of ["submitted", "under_review", "approved"] as const) {
      const a = await applicant(st, 100);
      assert.equal(await eraseAbandonedApplications(), 0, st);
      assert.equal((await prisma.technicianDocument.findUniqueOrThrow({ where: { id: a.doc.id } })).deletedAt, null);
      assert.ok(existsSync(join(config.storageDir, a.storedName)));
    }
    await applicant("contact_unverified", 100);
    await applicant("info_requested", 100);
    assert.equal(await eraseAbandonedApplications(), 2);
  });

  it("recent_upload_keeps_draft", async () => {
    const a = await applicant("draft", 120, 10);
    assert.equal(await eraseAbandonedApplications(), 0);
    assert.equal((await prisma.technicianDocument.findUniqueOrThrow({ where: { id: a.doc.id } })).deletedAt, null);
  });

  it("abandoned_open_change_request_file_removed", async () => {
    const a = await applicant("draft", 100);
    const storedName = `cr-${a.user.id}.bin`;
    writeFileSync(join(config.storageDir, storedName), "x");
    const cr = await prisma.changeRequest.create({ data: { userId: a.user.id, subject: "id_selfie", note: "x", storedName } });
    await eraseAbandonedApplications();
    const done = await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } });
    assert.equal(done.status, "withdrawn");
    assert.equal(done.reason, "retention");
    assert.equal(done.storedName, null);
    assert.equal(existsSync(join(config.storageDir, storedName)), false);
  });

  const mkRequest = (customerId: string, status: any, assigneeId: string | null = null) =>
    prisma.serviceRequest.create({ data: { code: `RT-${++seq}-${Date.now()}`, type: "remote", category: "x", description: "d", customerName: "n", customerPhone: "09121234567",
      status, customerId, assigneeId, closedAt: status === "resolved" ? new Date() : null } });
  const del = (c: { agent: Agent }) => c.agent.delete("/api/customer/me").set("Origin", ORIGIN);

  it("self_delete_erases_personal_fields_of_all_their_requests_at_once (audit F-13)", async () => {
    const c = await customerAgent(app);
    const rResolved = await mkRequest(c.userId, "resolved");
    const rNew = await mkRequest(c.userId, "new");
    await prisma.requestEvent.create({ data: { requestId: rResolved.id, fromStatus: "assigned", toStatus: "resolved", note: "secret note" } });
    await prisma.serviceRequest.update({ where: { id: rResolved.id }, data: { address: "خیابان x", closingNote: "n" } });
    assert.equal((await del(c)).status, 204);
    for (const r of [rResolved, rNew]) {
      const now = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
      assert.equal(now.customerName, null);
      assert.equal(now.customerPhone, null);
      assert.equal(now.address, null);
      assert.equal(now.description, "");
      assert.equal(now.closingNote, null);
      assert.ok(now.personalDataErasedAt);
      assert.equal(await prisma.requestEvent.count({ where: { requestId: r.id, note: { not: null } } }), 0);
      assert.equal(await prisma.auditLog.count({ where: { action: "request.personal_data_erased", target: r.id } }), 1);
    }
  });

  it("self_delete_cancels_open_requests", async () => {
    const c = await customerAgent(app);
    const rNew = await mkRequest(c.userId, "new");
    const rAssigned = await mkRequest(c.userId, "assigned", "tech-x");
    const rResolved = await mkRequest(c.userId, "resolved");
    assert.equal((await del(c)).status, 204);
    for (const r of [rNew, rAssigned]) {
      const now = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
      assert.equal(now.status, "cancelled");
      assert.ok(now.closedAt);
      assert.equal(await prisma.requestEvent.count({ where: { requestId: r.id, toStatus: "cancelled" } }), 1);
      assert.equal(await prisma.auditLog.count({ where: { action: "request.cancelled", target: r.id } }), 1);
    }
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: rResolved.id } })).status, "resolved");
    assert.equal(await prisma.requestEvent.count({ where: { requestId: rResolved.id } }), 0);
  });

  it("deleted_customer_assigned_request_cancelled", async () => {
    const c = await customerAgent(app);
    await prisma.user.create({ data: { id: "tech-1", name: "Tech One", email: "tech-1@example.test", role: "technician" } }); // taking a request asks for an account that works here
    const held = await mkRequest(c.userId, "assigned", "tech-1");
    const other = await mkRequest((await customerAgent(app)).userId, "new");
    await assert.rejects(claim(other.id, { kind: "technician", id: "tech-1" }), /ONE_ACTIVE_ONLY/);
    assert.equal((await del(c)).status, 204);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: held.id } })).status, "cancelled");
    assert.equal((await claim(other.id, { kind: "technician", id: "tech-1" })).status, "assigned");
  });

  it("self_delete_covers_all_open_statuses", async () => {
    const c = await customerAgent(app);
    const rows = [];
    for (const st of OPEN) rows.push(await mkRequest(c.userId, st, ["assigned", "in_progress", "waiting_customer"].includes(st) ? `tech-${st}` : null));
    assert.equal((await del(c)).status, 204);
    for (const r of rows) {
      assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "cancelled", r.status);
      const ev = await prisma.requestEvent.findFirstOrThrow({ where: { requestId: r.id } });
      assert.equal(ev.note, null); // erased with the rest at deletion (audit F-13)
      assert.equal(ev.fromStatus, r.status);
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "request.cancelled", target: r.id } });
      assert.equal((audit.details as any).by, "customer");
    }
  });

  it("delete_rolls_back_on_failure", async () => {
    const c = await customerAgent(app);
    const r = await mkRequest(c.userId, "new");
    await prisma.$executeRawUnsafe(`CREATE FUNCTION test_fail_cancel() RETURNS trigger AS $$ BEGIN IF NEW.action = 'request.cancelled' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_cancel BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION test_fail_cancel()`);
    try {
      assert.ok((await del(c)).status >= 500);
      assert.ok(await prisma.user.findUnique({ where: { id: c.userId } }));
      assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "new");
      assert.equal(await prisma.requestEvent.count({ where: { requestId: r.id } }), 0);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_fail_cancel ON audit_log`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_fail_cancel()`);
    }
  });

  it("inactive_customer_delete_cancels_open_requests", async () => {
    const c = await customerAgent(app);
    const r = await mkRequest(c.userId, "in_progress", "tech-in");
    await prisma.customerProfile.upsert({ where: { userId: c.userId }, create: { userId: c.userId, lastActiveAt: ago(400) }, update: { lastActiveAt: ago(400) } });
    assert.equal(await eraseInactiveCustomers(), 1);
    assert.equal(await prisma.user.findUnique({ where: { id: c.userId } }), null);
    const now = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
    assert.equal(now.status, "cancelled");
    assert.equal(now.customerId, null);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "request.cancelled", target: r.id } });
    assert.equal((audit.details as any).by, "retention");
  });

  it("inactive_customer_delete_erases_personal_fields_of_all_their_requests", async () => {
    const c = await customerAgent(app);
    const rResolved = await mkRequest(c.userId, "resolved");
    const rNew = await mkRequest(c.userId, "new");
    await prisma.requestEvent.create({ data: { requestId: rResolved.id, fromStatus: "assigned", toStatus: "resolved", note: "secret note" } });
    await prisma.customerProfile.upsert({ where: { userId: c.userId }, create: { userId: c.userId, lastActiveAt: ago(400) }, update: { lastActiveAt: ago(400) } });
    assert.equal(await eraseInactiveCustomers(), 1);
    for (const r of [rResolved, rNew]) {
      const row = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
      assert.equal(row.customerName, null);
      assert.equal(row.customerPhone, null);
      assert.ok(row.personalDataErasedAt);
      assert.equal(row.description, "");
    }
    assert.equal((await prisma.requestEvent.findMany({ where: { requestId: rResolved.id } })).every((e) => e.note === null), true);
  });

  it("inactive_customer_active_since_lookup_kept", async () => {
    const c = await customerAgent(app);
    const r = await mkRequest(c.userId, "new");
    await prisma.customerProfile.upsert({ where: { userId: c.userId }, create: { userId: c.userId, lastActiveAt: ago(400) }, update: { lastActiveAt: ago(400) } });
    const n = await eraseInactiveCustomers(new Date(), () => prisma.customerProfile.update({ where: { userId: c.userId }, data: { lastActiveAt: new Date() } }).then(() => undefined));
    assert.equal(n, 0);
    assert.ok(await prisma.user.findUnique({ where: { id: c.userId } }));
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "new");
  });

  it("inactive_customer_failure_skipped_rest_continue", async () => {
    const bad = await customerAgent(app);
    const good = await customerAgent(app);
    await mkRequest(bad.userId, "new");
    for (const u of [bad.userId, good.userId]) await prisma.customerProfile.upsert({ where: { userId: u }, create: { userId: u, lastActiveAt: ago(400) }, update: { lastActiveAt: ago(400) } });
    await prisma.$executeRawUnsafe(`CREATE FUNCTION test_fail_cancel() RETURNS trigger AS $$ BEGIN IF NEW.action = 'request.cancelled' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_fail_cancel BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION test_fail_cancel()`);
    try {
      assert.equal(await eraseInactiveCustomers(), 1);
      assert.ok(await prisma.user.findUnique({ where: { id: bad.userId } }));
      assert.equal(await prisma.user.findUnique({ where: { id: good.userId } }), null);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_fail_cancel ON audit_log`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_fail_cancel()`);
    }
  });

  it("customer_delete_erases_request_personal_data_at_once_and_the_12_month_job_leaves_it", async () => {
    const c = await customerAgent(app);
    const r = await mkRequest(c.userId, "new");
    assert.equal((await del(c)).status, 204);
    const erased = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
    assert.equal(erased.customerName, null);
    assert.equal(erased.customerPhone, null);
    assert.ok(erased.personalDataErasedAt);
    await eraseOldRequests(new Date(Date.now() + 366 * DAY)); // other rows may be due; this one was erased at deletion (audit F-13)
    const after = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
    assert.equal(after.personalDataErasedAt?.getTime(), erased.personalDataErasedAt.getTime());
    assert.equal(await prisma.auditLog.count({ where: { action: "request.personal_data_erased", target: r.id } }), 1);
  });

  it("prune_expired_auth", async () => {
    const c = await customerAgent(app);
    await prisma.session.updateMany({ where: { userId: c.userId }, data: { expiresAt: ago(1) } });
    const live = await customerAgent(app);
    await prisma.verification.createMany({ data: [
      { id: "v-old", identifier: "a", value: "1", expiresAt: ago(1) },
      { id: "v-new", identifier: "b", value: "2", expiresAt: new Date(Date.now() + DAY) }] });
    const liveBefore = await prisma.session.count({ where: { userId: live.userId } });
    for (const [k, ms] of [["old", -1000], ["new", 60_000]] as const) {
      await prisma.signInTry.create({ data: { id: `try-${k}`, kind: "reset", name: "x", expiresAt: new Date(Date.now() + ms) } });
      await prisma.accountRecovery.create({ data: { id: `rec-${k}`, userId: live.userId, codeHash: "x", byId: "x", reason: "x", expiresAt: new Date(Date.now() + ms) } });
    }
    const res = await pruneExpiredAuth();
    assert.deepEqual([(await prisma.signInTry.findMany({ where: { id: { startsWith: "try-" } } })).map((r) => r.id), (await prisma.accountRecovery.findMany()).map((r) => r.id)], [["try-new"], ["rec-new"]]);
    assert.ok(res.sessions >= 1);
    assert.equal(res.verifications, 1);
    assert.equal(await prisma.session.count({ where: { userId: c.userId } }), 0);
    assert.equal(await prisma.session.count({ where: { userId: live.userId } }), liveBefore);
    assert.deepEqual((await prisma.verification.findMany({ where: { id: { in: ["v-old", "v-new"] } } })).map((v) => v.id), ["v-new"]);
  });

  describe("rejected, withdrawn and unverified applicants are removed after 90 days (audit F-13)", () => {
    const gone = async (userId: string) => (await Promise.all([
      prisma.user.count({ where: { id: userId } }), prisma.technicianApplication.count({ where: { userId } }), prisma.technicianProfile.count({ where: { userId } }),
      prisma.technicianDocument.count({ where: { userId } }), prisma.declarationAcceptance.count({ where: { userId } }), prisma.session.count({ where: { userId } }),
    ])).every((n) => n === 0);
    it("an account of the former sign-up: removes it with all its rows and files, writes an audit row", async () => {
      const out: { user: { id: string }; storedName: string }[] = [];
      for (const st of ["rejected", "withdrawn", "contact_unverified"] as const) {
        const a = await applicant("draft", 91, 91, oldApplicant);
        await prisma.technicianApplication.update({ where: { userId: a.user.id }, data: { status: st, updatedAt: ago(91) } });
        await prisma.technicianProfile.upsert({ where: { userId: a.user.id }, create: { userId: a.user.id }, update: {} });
        await prisma.declarationAcceptance.create({ data: { userId: a.user.id, key: "k", version: "v" } });
        await prisma.session.create({ data: { id: `s-${a.user.id}`, token: `t-${a.user.id}`, userId: a.user.id, expiresAt: new Date(Date.now() + DAY) } });
        out.push(a);
      }
      assert.equal(await eraseStaleApplicants(), 3);
      for (const a of out) {
        assert.ok(await gone(a.user.id));
        assert.equal(existsSync(join(config.storageDir, a.storedName)), false);
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "applicant.erased", target: a.user.id } });
        assert.deepEqual(audit.details, { by: "retention", status: (audit.details as any).status });
        NO_CONTACT(audit.details);
      }
      assert.equal(await eraseStaleApplicants(), 0);
    });
    it("keeps anyone who was ever approved, admin and customer accounts, and the 89-day-old; removes the 91-day-old", async () => {
      const reject = (id: string, days: number) => prisma.technicianApplication.update({ where: { userId: id }, data: { status: "rejected", updatedAt: ago(days) } });
      const wasApproved = await applicant("draft", 200);
      await reject(wasApproved.user.id, 200);
      await prisma.auditLog.create({ data: { action: "application.approved", actorId: null, target: wasApproved.user.id, details: { from: "under_review", to: "approved" } } });
      const admin = await applicant("draft", 200);
      await reject(admin.user.id, 200);
      await prisma.user.update({ where: { id: admin.user.id }, data: { role: "admin" } });
      const c = await customerAgent(app);
      await prisma.technicianApplication.create({ data: { userId: c.userId, status: "rejected", updatedAt: ago(200) } });
      const young = await applicant("draft", 89);
      await reject(young.user.id, 89);
      const old = await applicant("draft", 91, 91, oldApplicant);
      await reject(old.user.id, 91);
      assert.equal(await eraseStaleApplicants(), 2); // of the customer only the application
      assert.equal(await prisma.technicianApplication.count({ where: { userId: c.userId } }), 0);
      assert.equal(await prisma.user.count({ where: { id: { in: [wasApproved.user.id, admin.user.id, c.userId, young.user.id] } } }), 4);
      assert.equal(await prisma.user.count({ where: { id: old.user.id } }), 0);
    });
    it("keeps the young, the other statuses, and customers", async () => {
      const young = await applicant("draft", 10);
      await prisma.technicianApplication.update({ where: { userId: young.user.id }, data: { status: "rejected", updatedAt: ago(10) } });
      const old = await applicant("draft", 200);
      await prisma.technicianApplication.update({ where: { userId: old.user.id }, data: { status: "approved", updatedAt: ago(200) } });
      const c = await customerAgent(app);
      assert.equal(await eraseStaleApplicants(), 0);
      assert.equal(await prisma.user.count({ where: { id: { in: [young.user.id, old.user.id, c.userId] } } }), 3);
    });
  });

  describe("stored files without a live row (audit F-06)", () => {
    // A private folder per test: the count of removed files is exact, and nothing else in the shared test folder is touched.
    let saved: string, dir: string;
    beforeEach(() => { saved = config.storageDir; dir = mkdtempSync(join(tmpdir(), "sweep-")); config.storageDir = dir; });
    afterEach(() => { config.storageDir = saved; rmSync(dir, { recursive: true, force: true }); });
    const stored = (ext = "png") => `${randomUUID()}.${ext}`; // the names storeUploadedFile makes
    const put = (name: string, hoursOld: number) => {
      const f = join(config.storageDir, name);
      writeFileSync(f, "x");
      const t = new Date(Date.now() - hoursOld * 3_600_000);
      utimesSync(f, t, t);
      return f;
    };
    it("sweep_removes_old_orphans_keeps_live_young_and_foreign_files", async () => {
      const live = await applicant("approved", 1);
      const liveName = stored();
      put(liveName, 48);
      await prisma.technicianDocument.update({ where: { id: live.doc.id }, data: { storedName: liveName } });
      const crName = stored("pdf");
      put(crName, 48);
      await prisma.changeRequest.create({ data: { userId: live.user.id, subject: "id_selfie", note: "x", storedName: crName } });
      const orphan = put(stored("jpg"), 48);
      const young = put(stored(), 1);
      const deletedName = stored();
      put(deletedName, 48);
      await prisma.technicianDocument.create({ data: { userId: live.user.id, type: "certificate", storedName: deletedName, originalName: "d.png", mimeType: "image/png", size: 1, deletedAt: new Date() } });
      // Old files that are not ours (not a generated name) are never touched.
      const foreign = [".gitkeep", "notes.txt", "backup.bin", `${randomUUID()}.exe`, `${randomUUID().toUpperCase()}.png`].map((n) => put(n, 48));
      assert.equal(await sweepOrphanFiles(), 2); // the orphan and the deleted row's file
      assert.equal(existsSync(orphan), false);
      assert.equal(existsSync(join(config.storageDir, deletedName)), false);
      assert.ok(existsSync(young));
      assert.ok(existsSync(join(config.storageDir, liveName)));
      assert.ok(existsSync(join(config.storageDir, crName)));
      for (const f of foreign) assert.ok(existsSync(f), f);
    });
    it("sweep_never_follows_symlinks_or_enters_folders", async () => {
      const outside = join(dir, "..", `outside-${randomUUID()}.txt`);
      writeFileSync(outside, "keep");
      try {
        symlinkSync(outside, join(config.storageDir, stored()));
        const folder = join(config.storageDir, stored());
        mkdirSync(folder);
        writeFileSync(join(folder, "inner.bin"), "x");
        utimesSync(join(folder, "inner.bin"), new Date(0), new Date(0));
        assert.equal(await sweepOrphanFiles(), 0);
        assert.ok(existsSync(outside));
        assert.ok(existsSync(join(folder, "inner.bin")));
      } finally { rmSync(outside, { force: true }); }
    });
    it("retention_keeps_going_when_one_file_cannot_be_removed", async () => {
      const a = await applicant("draft", 1);
      await prisma.technicianApplication.update({ where: { userId: a.user.id }, data: { status: "rejected", decidedAt: ago(100) } });
      const stuck = `sw-stuck-${Date.now()}-${seq}`;
      mkdirSync(join(config.storageDir, stuck)); // unlink on a folder fails
      await prisma.technicianDocument.create({ data: { userId: a.user.id, type: "certificate", storedName: stuck, originalName: "b.png", mimeType: "image/png", size: 1, createdAt: ago(100) } });
      await runRetention(); // must not throw
      assert.equal(existsSync(join(config.storageDir, a.storedName)), false, "the other document is still removed");
      assert.equal(await prisma.technicianDocument.count({ where: { userId: a.user.id, deletedAt: null } }), 0);
    });
  });

  it("the daily run deletes nothing when the clock is far past the last activity", async () => {
    const c = await customerAgent(app);
    await assert.rejects(runDaily(new Date(Date.now() + 400 * 86_400_000)), /server's date/);
    assert.equal(await prisma.user.count({ where: { id: c.userId } }), 1);
    assert.match(await runDaily(), /document\(s\) deleted/);
    // activity written under the wrong clock doesn't open the way: the last run counts
    await prisma.auditLog.create({ data: { action: "test.activity", createdAt: new Date(Date.now() + 399 * 86_400_000) } });
    await assert.rejects(runDaily(new Date(Date.now() + 400 * 86_400_000)), /clock-is-right/);
    assert.match(await runDaily(), /document\(s\) deleted/);
  });
});
