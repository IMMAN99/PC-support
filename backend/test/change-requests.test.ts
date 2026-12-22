import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { config } from "../src/config.js";
import { adminWithTotp, approvedTechnician, createAdmin, customerAgent, fixture, makeApp, ORIGIN, PASSWORD, prisma, resetAll, signIn, signUpTechnician,
  type Agent } from "./helpers.js";

describe("change requests", () => {
  let app: INestApplication;
  let admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); await prisma.changeRequest.deleteMany(); admin = (await adminWithTotp(app)).agent; });

  const onDisk = (storedName: string) => existsSync(join(config.storageDir, storedName));
  const send = (agent: Agent, f: { subject?: string; note?: string; newName?: string; file?: [Buffer, string] }) => {
    let r = agent.post("/api/technician/change-requests").set("Origin", ORIGIN);
    if (f.subject !== undefined) r = r.field("subject", f.subject);
    if (f.note !== undefined) r = r.field("note", f.note);
    if (f.newName !== undefined) r = r.field("newName", f.newName);
    if (f.file) r = r.attach("file", f.file[0], f.file[1]);
    return r;
  };
  const jpg = (): [Buffer, string] => [fixture("national-id-sample.jpg"), "id.jpg"];
  const tech = (email = "cr1@example.test") => approvedTechnician(app, admin, email);
  const post = (agent: Agent, path: string, body: object = {}) => agent.post(path).set("Origin", ORIGIN).send(body);
  const account = async (agent: Agent) => (await agent.get("/api/technician/account")).body;

  it("document subject: file required, JPG/PNG by content, note 1–1000, known subject; one open per subject", async () => {
    const t = await tech();
    const ok = await send(t.agent, { subject: "national_id", note: "کارت ملی جدید دارم", file: jpg() });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.deepEqual(Object.keys(ok.body).sort(), ["createdAt", "decidedAt", "hasFile", "id", "newName", "note", "reason", "status", "subject"]);
    assert.equal(ok.body.hasFile, true);
    assert.equal(ok.body.status, "open");
    const row = await prisma.changeRequest.findUniqueOrThrow({ where: { id: ok.body.id } });
    assert.ok(onDisk(row.storedName!));

    const filesBefore = readdirSync(config.storageDir).length;
    const again = await send(t.agent, { subject: "national_id", note: "دوباره", file: jpg() });
    assert.equal(again.status, 409);
    assert.equal(readdirSync(config.storageDir).length, filesBefore); // the refused upload left nothing behind
    assert.equal(again.body.message, "CHANGE_REQUEST_OPEN");
    assert.equal((await send(t.agent, { subject: "certificate", note: "مدرک", file: [fixture("national-id-sample.png"), "c.png"] })).status, 201);

    const bad = async (f: Parameters<typeof send>[1], code: string) => {
      const res = await send(t.agent, f);
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.message, code);
    };
    await bad({ subject: "criminal_record", note: "x" }, "FILE_REQUIRED");
    await bad({ subject: "criminal_record", note: "x", file: [Buffer.from("plain text"), "a.txt"] }, "FILE_TYPE_NOT_ALLOWED");
    await bad({ subject: "criminal_record", note: "  ", file: jpg() }, "NOTE_REQUIRED");
    await bad({ subject: "criminal_record", file: jpg() }, "NOTE_REQUIRED");
    await bad({ subject: "criminal_record", note: "ا".repeat(1001), file: jpg() }, "NOTE_TOO_LONG");
    await bad({ subject: "passport", note: "x", file: jpg() }, "UNKNOWN_SUBJECT");
    await bad({ note: "x", file: jpg() }, "UNKNOWN_SUBJECT");
    assert.equal((await send(t.agent, { subject: "criminal_record", note: "ا".repeat(1000), file: jpg() })).status, 201);
  });

  it("a failed audit write after the row is saved keeps the row's file (audit B-9)", async () => {
    const t = await tech();
    const audit = prisma.auditLog as any, real = audit.create;
    audit.create = () => { throw new Error("audit down"); };
    try { await send(t.agent, { subject: "national_id", note: "کارت تازه", file: jpg() }); } finally { audit.create = real; }
    const row = await prisma.changeRequest.findFirst({ where: { userId: t.userId } });
    assert.ok(row?.storedName, "the request was saved");
    assert.ok(onDisk(row.storedName), "the saved request still has its file");
  });

  it("name subject: newName 3–100 required, file optional", async () => {
    const t = await tech();
    for (const newName of [undefined, "ab", "x".repeat(101)]) {
      const res = await send(t.agent, { subject: "name", note: "اشتباه تایپی", newName });
      assert.equal(res.status, 400);
      assert.equal(res.body.message, "INVALID_NAME");
    }
    const res = await send(t.agent, { subject: "name", note: "اشتباه تایپی", newName: "  نام تازه " });
    assert.equal(res.status, 201);
    assert.equal(res.body.newName, "نام تازه");
    assert.equal(res.body.hasFile, false);
    assert.equal((await send(t.agent, { subject: "name", note: "دوباره", newName: "نام دیگر" })).status, 409);
  });

  it("before approval: name requests only (create, list, withdraw, admin approves); document subjects → 403 NOT_APPROVED", async () => {
    const pending = await signUpTechnician(app, "pend@example.test");
    const list = async () => (await pending.get("/api/technician/change-requests")).body as { id: string; status: string; subject: string }[];
    assert.deepEqual(await list(), []);

    const doc = await send(pending, { subject: "national_id", note: "x", file: jpg() });
    assert.equal(doc.status, 403);
    assert.equal(doc.body.message, "NOT_APPROVED");
    assert.equal(await prisma.changeRequest.count(), 0);

    const made = await send(pending, { subject: "name", note: "اشتباه تایپی", newName: "نام تازه" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual((await list()).map((r) => [r.id, r.status, r.subject]), [[made.body.id, "open", "name"]]);
    assert.equal((await send(pending, { subject: "name", note: "دوباره", newName: "نام دیگر" })).status, 409);
    assert.equal((await post(pending, `/api/technician/change-requests/${made.body.id}/withdraw`)).status, 204);
    assert.equal((await list())[0].status, "withdrawn");
    assert.equal((await pending.get("/api/technician/account")).status, 403, "the account route stays approved-only");

    const again = await send(pending, { subject: "name", note: "اشتباه تایپی", newName: "نام اصلاح‌شده" });
    assert.equal((await post(admin, `/api/admin/change-requests/${again.body.id}/approve`)).status, 204);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "pend@example.test" } });
    assert.equal(user.name, "نام اصلاح‌شده");
  });

  it("the change-request routes are for technicians only (customer and admin refused)", async () => {
    const c = await customerAgent(app);
    for (const agent of [c.agent, admin]) {
      assert.equal((await agent.get("/api/technician/change-requests")).status, 403);
      assert.equal((await send(agent, { subject: "name", note: "x", newName: "نام تازه" })).status, 403);
    }
  });

  it("withdraw: own open request → 204 and the file is gone; others' → 404; decided → 409", async () => {
    const a = await tech("wa@example.test");
    const b = await tech("wb@example.test");
    const made = await send(a.agent, { subject: "national_id", note: "x", file: jpg() });
    const row = await prisma.changeRequest.findUniqueOrThrow({ where: { id: made.body.id } });

    assert.equal((await post(b.agent, `/api/technician/change-requests/${row.id}/withdraw`)).status, 404);
    assert.equal((await prisma.changeRequest.findUniqueOrThrow({ where: { id: row.id } })).status, "open");
    assert.equal((await post(a.agent, `/api/technician/change-requests/${row.id}/withdraw`)).status, 204);
    assert.equal((await prisma.changeRequest.findUniqueOrThrow({ where: { id: row.id } })).status, "withdrawn");
    assert.equal(onDisk(row.storedName!), false);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "change_request.withdrawn", target: row.id, actorId: a.userId } }));

    const again = await post(a.agent, `/api/technician/change-requests/${row.id}/withdraw`);
    assert.equal(again.status, 409);
    assert.equal(again.body.message, "NOT_OPEN");
    // after withdrawing, the subject is free again
    assert.equal((await send(a.agent, { subject: "national_id", note: "y", file: jpg() })).status, 201);
  });

  it("technicians see only their own requests", async () => {
    const a = await tech("sa@example.test");
    const b = await tech("sb@example.test");
    await send(a.agent, { subject: "name", note: "x", newName: "نام تازه" });
    assert.equal((await account(a.agent)).changeRequests.length, 1);
    assert.deepEqual((await account(b.agent)).changeRequests, []);
  });

  it("approve document: old document soft-deleted and its file removed, new document takes the uploaded file", async () => {
    const t = await tech();
    const old = await prisma.technicianDocument.findFirstOrThrow({ where: { userId: t.userId, type: "national_id", deletedAt: null } });
    const made = await send(t.agent, { subject: "national_id", note: "کارت جدید", file: jpg() });
    const cr = await prisma.changeRequest.findUniqueOrThrow({ where: { id: made.body.id } });
    assert.ok(onDisk(old.storedName));

    const res = await post(admin, `/api/admin/change-requests/${cr.id}/approve`);
    assert.equal(res.status, 204, JSON.stringify(res.body));
    const done = await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } });
    assert.equal(done.status, "approved");
    assert.ok(done.documentId && done.decidedAt && done.decidedBy);
    assert.equal(onDisk(old.storedName), false);
    assert.notEqual((await prisma.technicianDocument.findUniqueOrThrow({ where: { id: old.id } })).deletedAt, null);
    const fresh = await prisma.technicianDocument.findUniqueOrThrow({ where: { id: done.documentId } });
    assert.equal(fresh.storedName, cr.storedName);
    assert.equal(fresh.type, "national_id");
    assert.equal(fresh.userId, t.userId);
    assert.equal(fresh.deletedAt, null);
    assert.ok(onDisk(fresh.storedName));
    assert.equal(await prisma.technicianDocument.count({ where: { userId: t.userId, type: "national_id", deletedAt: null } }), 1);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "change_request.approved", target: cr.id } });
    assert.doesNotMatch(JSON.stringify(audit.details), /\.(jpg|png|pdf)/);

    assert.equal((await post(admin, `/api/admin/change-requests/${cr.id}/approve`)).status, 409); // already decided
    const view = (await account(t.agent)).changeRequests[0];
    assert.equal(view.status, "approved");
  });

  it("approve name: saved on the account; the admin's typed name wins over the request's", async () => {
    const a = await tech("na@example.test");
    const b = await tech("nb@example.test");
    const ra = (await send(a.agent, { subject: "name", note: "x", newName: "نام درخواستی" })).body.id;
    const rb = (await send(b.agent, { subject: "name", note: "x", newName: "نام درخواستی دو" })).body.id;

    assert.equal((await post(admin, `/api/admin/change-requests/${ra}/approve`, { newName: "نام تازه" })).status, 204);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: a.userId } })).name, "نام تازه");
    assert.equal((await post(admin, `/api/admin/change-requests/${rb}/approve`)).status, 204);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: b.userId } })).name, "نام درخواستی دو");
    assert.equal((await a.agent.get("/api/me")).body.name, "نام تازه");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "change_request.approved", target: ra } });
    assert.doesNotMatch(JSON.stringify(audit.details), /نام تازه|نام درخواستی/, "no full names in the audit row (audit F-05)");
  });

  it("approve name with a bad typed name is refused and nothing changes", async () => {
    const t = await tech();
    const id = (await send(t.agent, { subject: "name", note: "x", newName: "نام درخواستی" })).body.id;
    for (const newName of ["ab", "", "   ", "x".repeat(101)]) { // a present but empty/short name must not fall back to the request's
      const res = await post(admin, `/api/admin/change-requests/${id}/approve`, { newName });
      assert.equal(res.status, 400, JSON.stringify(newName));
      assert.equal(res.body.message, "INVALID_NAME");
    }
    assert.equal((await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).status, "open");
  });

  it("reject: reason required; file removed; the technician sees the reason", async () => {
    const t = await tech();
    const made = await send(t.agent, { subject: "id_selfie", note: "x", file: jpg() });
    const cr = await prisma.changeRequest.findUniqueOrThrow({ where: { id: made.body.id } });
    for (const body of [{}, { reason: "ab" }, { reason: "   " }]) {
      const res = await post(admin, `/api/admin/change-requests/${cr.id}/reject`, body);
      assert.equal(res.status, 400);
      assert.equal(res.body.message, "REASON_REQUIRED");
    }
    assert.ok(onDisk(cr.storedName!));
    assert.equal((await post(admin, `/api/admin/change-requests/${cr.id}/reject`, { reason: "عکس خوانا نیست" })).status, 204);
    const done = await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } });
    assert.equal(done.status, "rejected");
    assert.equal(onDisk(cr.storedName!), false);
    const view = (await account(t.agent)).changeRequests[0];
    assert.equal(view.status, "rejected");
    assert.equal(view.reason, "عکس خوانا نیست");
    assert.equal(view.hasFile, false);
    assert.equal((await post(t.agent, `/api/technician/change-requests/${cr.id}/withdraw`)).status, 409);
    assert.equal((await post(admin, `/api/admin/change-requests/${cr.id}/reject`, { reason: "دوباره" })).status, 409);
  });

  it("admin list (open first, then newest) and detail with the current name and documents", async () => {
    const t = await tech();
    const first = (await send(t.agent, { subject: "name", note: "x", newName: "نام تازه" })).body.id;
    const second = (await send(t.agent, { subject: "national_id", note: "y", file: jpg() })).body.id;
    await post(admin, `/api/admin/change-requests/${first}/reject`, { reason: "نیاز نیست" });
    const third = (await send(t.agent, { subject: "name", note: "z", newName: "نام دیگر" })).body.id;

    const list = (await admin.get("/api/admin/change-requests")).body;
    assert.deepEqual(list.map((r: { id: string }) => r.id), [third, second, first]);
    assert.deepEqual(Object.keys(list[0].user).sort(), ["email", "id", "name"]);
    assert.equal(list[0].user.id, t.userId);

    const d = (await admin.get(`/api/admin/change-requests/${second}`)).body;
    assert.equal(d.currentName, "کارشناس آزمایشی");
    assert.equal(d.currentDocuments.length, 1);
    assert.deepEqual(Object.keys(d.currentDocuments[0]).sort(), ["createdAt", "id"]);
    assert.equal((await admin.get(`/api/admin/change-requests/${third}`)).body.currentDocuments.length, 0);
  });

  it("admin streams the upload with safe headers, audited without file name; gone once decided", async () => {
    const t = await tech();
    const id = (await send(t.agent, { subject: "id_selfie", note: "x", file: [fixture("national-id-sample.png"), "secret-name.png"] })).body.id;
    const res = await admin.get(`/api/admin/change-requests/${id}/file`);
    assert.equal(res.status, 200);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["content-disposition"], 'inline; filename="document.png"');
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "document.viewed", target: id } });
    assert.equal((audit.details as { changeRequest?: string }).changeRequest, id);
    assert.doesNotMatch(JSON.stringify(audit.details), /secret-name/);
    await post(admin, `/api/admin/change-requests/${id}/reject`, { reason: "نامناسب" });
    assert.equal((await admin.get(`/api/admin/change-requests/${id}/file`)).status, 404);
  });

  it("admin without TOTP and technicians cannot use any admin route", async () => {
    const t = await tech();
    const id = (await send(t.agent, { subject: "name", note: "x", newName: "نام تازه" })).body.id;
    await createAdmin("nototp@example.test", "No TOTP", PASSWORD);
    const weak = (await signIn(app, "nototp@example.test")).agent;
    for (const agent of [weak, t.agent]) {
      assert.equal((await agent.get("/api/admin/change-requests")).status, 403);
      assert.equal((await agent.get(`/api/admin/change-requests/${id}`)).status, 403);
      assert.equal((await agent.get(`/api/admin/change-requests/${id}/file`)).status, 403);
      assert.equal((await post(agent, `/api/admin/change-requests/${id}/approve`)).status, 403);
      assert.equal((await post(agent, `/api/admin/change-requests/${id}/reject`, { reason: "نه نه نه" })).status, 403);
    }
    assert.equal((await prisma.changeRequest.findUniqueOrThrow({ where: { id } })).status, "open");
  });

  it("two simultaneous requests for the same subject: exactly one is created", async () => {
    const t = await tech();
    const results = await Promise.all([1, 2, 3].map(() => send(t.agent, { subject: "name", note: "x", newName: "نام تازه" })));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409]);
    assert.equal(await prisma.changeRequest.count({ where: { userId: t.userId, status: "open" } }), 1);
  });
});
