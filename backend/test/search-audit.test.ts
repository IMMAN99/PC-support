import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, createRequest, customerAgent, makeApp, ORIGIN, prisma, resetAll, signUpTechnician, submittedTechnician, type Agent } from "./helpers.js";
import { eraseInactiveCustomers, eraseOldRequests, runRetention } from "../src/retention/retention.js";

// Part S Task 6 (spec §2 S-3, §10, §13): POST /api/admin/audit/search. audit_log is append-only, so every test finds its
// rows by a person id that no other test uses (never by "all rows").
type Item = { id: string; action: string; actorId: string | null; target: string | null; details: unknown; ip: string | null;
  createdAt: string; actorName: string | null; actorRole: string | null };
const DAY = 86_400_000;

describe("admin activity-log search (S-3)", () => {
  let app: INestApplication;
  let admin: Agent;
  let adminId: string;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); await prisma.$disconnect(); });
  beforeEach(async () => {
    await resetAll();
    admin = (await adminWithTotp(app)).agent;
    adminId = (await prisma.user.findUniqueOrThrow({ where: { email: "admin@example.test" } })).id;
  });

  const search = (body: unknown) => admin.post("/api/admin/audit/search").set("Origin", ORIGIN).send(body as object);
  const items = async (body: unknown) => {
    const res = await search(body);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.items as Item[];
  };
  const actions = async (body: unknown) => (await items(body)).map((i) => i.action).sort();
  const log = (action: string, actorId: string | null, target: string | null = null, createdAt?: Date) =>
    prisma.auditLog.create({ data: { action, actorId, target, ...(createdAt ? { createdAt } : {}) } });
  const tech = async (email: string) => { await signUpTechnician(app, email); return prisma.user.findUniqueOrThrow({ where: { email } }); };

  it("a technician is found as actor and as target; items carry the user's name and role", async () => {
    const t = await tech("s6.tech@example.test");
    const other = await tech("s6.other@example.test");
    await log("leave.requested", t.id);
    await log("leave.approved", adminId, t.id);
    await log("leave.requested", other.id);
    await log("leave.approved", adminId, other.id);
    const rows = await items({ person: t.id, action: "leave." });
    assert.deepEqual(rows.map((r) => r.action).sort(), ["leave.approved", "leave.requested"]);
    const asActor = rows.find((r) => r.actorId === t.id)!;
    assert.equal(asActor.actorName, t.name);
    assert.equal(asActor.actorRole, t.role);
    const asTarget = rows.find((r) => r.target === t.id)!;
    assert.equal(asTarget.actorName, "Test Admin");
    assert.equal(asTarget.actorRole, "admin");
    assert.deepEqual(Object.keys(asActor).sort(), ["actorId", "actorName", "actorRole", "action", "createdAt", "details", "id", "insideOfName", "ip", "target"].sort());
    for (const r of rows) assert.ok(r.actorId === t.id || r.target === t.id);
  });

  it("the same entries are found after the person's name, username and mobile change", async () => {
    const t = await tech("s6.change@example.test");
    await log("leave.requested", t.id);
    await log("leave.approved", adminId, t.id);
    const before = await actions({ person: t.id, action: "leave." });
    assert.equal(before.length, 2);
    await prisma.user.update({ where: { id: t.id }, data: { name: "نام کاملاً جدید", username: "brand_new_name", phoneNumber: "09129998877" } });
    assert.deepEqual(await actions({ person: t.id, action: "leave." }), before);
    assert.deepEqual(await actions({ person: t.id.slice(0, 8), action: "leave." }), before);
    assert.equal((await items({ person: t.id, action: "leave." })).find((r) => r.actorId === t.id)!.actorName, "نام کاملاً جدید");
  });

  it("a deleted customer (DELETE /customer/me) is found by id and by its first 8 characters; actorName is null", async () => {
    const c = await customerAgent(app);
    await log("request.created", c.userId);
    const del = await c.agent.delete("/api/customer/me").set("Origin", ORIGIN);
    assert.equal(del.status, 204);
    assert.equal(await prisma.user.count({ where: { id: c.userId } }), 0);
    for (const person of [c.userId, c.userId.slice(0, 8)]) {
      const rows = await items({ person });
      assert.ok(rows.some((r) => r.action === "customer.deleted" && r.target === c.userId), person);
      const mine = rows.find((r) => r.action === "request.created")!;
      assert.equal(mine.action, "request.created");
      assert.equal(mine.actorName, null);
      assert.equal(mine.actorRole, null);
    }
  });

  it("an erased inactive customer (user row deleted by retention) is found the same way", async () => {
    const c = await customerAgent(app);
    await log("request.created", c.userId);
    await prisma.customerProfile.update({ where: { userId: c.userId }, data: { lastActiveAt: new Date(Date.now() - 400 * DAY) } });
    assert.ok((await eraseInactiveCustomers()) >= 1);
    assert.equal(await prisma.user.count({ where: { id: c.userId } }), 0);
    for (const person of [c.userId, c.userId.slice(0, 8)]) {
      const rows = await items({ person });
      assert.deepEqual(rows.map((r) => r.action).filter((a) => a === "customer.deleted" || a === "request.created").sort(), ["customer.deleted", "request.created"], person);
      assert.ok(rows.filter((r) => r.actorId === c.userId).every((r) => r.actorName === null && r.actorRole === null));
    }
  });

  it("a customer whose requests were erased (account kept) is found normally", async () => {
    const c = await customerAgent(app);
    await log("request.created", c.userId);
    const r = await createRequest(app, {}, c);
    const closed = new Date(Date.now() - 400 * DAY);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "resolved", closedAt: closed } });
    assert.ok((await eraseOldRequests()) >= 1);
    const rows = await items({ person: c.userId });
    assert.ok(rows.length >= 1);
    assert.ok(rows.every((x) => x.actorId === c.userId && x.actorRole === "customer" && x.actorName !== undefined));
    assert.equal(await prisma.user.count({ where: { id: c.userId } }), 1);
  });

  it("a technician whose documents were erased by retention (user kept) is found normally", async () => {
    const t = await submittedTechnician(app, "s6.docs@example.test");
    await log("s6.marker", t.userId);
    await prisma.technicianApplication.update({ where: { id: t.applicationId }, data: { status: "rejected", decidedAt: new Date(Date.now() - 100 * DAY) } });
    assert.ok((await runRetention()) >= 1);
    const rows = await items({ person: t.userId, action: "s6.marker" });
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].actorName, null);
  });

  it("another user's entries are never included; LIKE wildcards in person are literal", async () => {
    const a = await tech("s6.a@example.test");
    const b = await tech("s6.b@example.test");
    await log("leave.requested", a.id);
    await log("leave.requested", b.id);
    const mine = await items({ person: a.id });
    assert.ok(mine.length >= 1);
    for (const r of mine) assert.ok(r.actorId === a.id || r.target === a.id);
    for (const person of ["%%%%%%%%", "________", `${a.id.slice(0, 7)}%`, "\\\\\\\\\\\\\\\\"]) assert.deepEqual(await items({ person }), [], person);
  });

  it("action is a prefix: `leave.` matches leave.* only, wildcards are literal", async () => {
    const who = randomUUID();
    for (const a of ["leave.requested", "leave.approved", "leaveX.other", "leave_x.y", "request.created"]) await log(a, who);
    assert.deepEqual(await actions({ person: who, action: "leave." }), ["leave.approved", "leave.requested"]);
    assert.deepEqual(await actions({ person: who, action: "leave" }), ["leave.approved", "leave.requested", "leaveX.other", "leave_x.y"]);
    assert.deepEqual(await actions({ person: who, action: "leave_" }), ["leave_x.y"]);
    assert.deepEqual(await actions({ person: who, action: "%" }), []);
    assert.deepEqual(await actions({ person: who, action: "leave.requested" }), ["leave.requested"]);
    assert.deepEqual(await actions({ person: who, action: "eave." }), []);
    assert.equal((await items({ person: who })).length, 5);
  });

  it("dates are inclusive Tehran days (UTC+03:30), alone and combined", async () => {
    const who = randomUUID();
    // Tehran 2001-03-05 00:00 = 2001-03-04T20:30Z; Tehran 2001-03-06 00:00 = 2001-03-05T20:30Z
    const at = (iso: string) => new Date(iso);
    await log("t.before", who, null, at("2001-03-04T20:29:59.999Z"));
    await log("t.first", who, null, at("2001-03-04T20:30:00.000Z"));
    await log("t.last", who, null, at("2001-03-05T20:29:59.999Z"));
    await log("t.next", who, null, at("2001-03-05T20:30:00.000Z"));
    assert.deepEqual(await actions({ person: who, from: "2001-03-05", to: "2001-03-05" }), ["t.first", "t.last"]);
    assert.deepEqual(await actions({ person: who, to: "2001-03-05" }), ["t.before", "t.first", "t.last"]);
    assert.deepEqual(await actions({ person: who, from: "2001-03-05" }), ["t.first", "t.last", "t.next"]);
    assert.deepEqual(await actions({ person: who, from: "2001-03-06", to: "2001-03-06" }), ["t.next"]);
    assert.deepEqual(await actions({ person: who, from: "2001-03-05", to: "2001-03-05", action: "t.l" }), ["t.last"]);
    assert.deepEqual(await actions({ person: who, from: "2001-12-31", to: "2001-12-31" }), []);
  });

  it("pages with a signed cursor bound to the filters; total only on page 1", async () => {
    const who = randomUUID();
    const base = Date.parse("2002-05-05T10:00:00Z");
    for (let i = 0; i < 5; i++) await log(`p.${i}`, who, null, new Date(base + i * 1000));
    await log("p.same-time-a", who, null, new Date(base)); // same createdAt as p.0: tie broken by id
    const sinceP1 = new Date();
    const p1 = await search({ person: who, limit: 4 });
    assert.equal(p1.status, 200);
    assert.equal(p1.body.mode, "all");
    assert.equal(p1.body.total, 6);
    assert.equal(p1.body.items.length, 4);
    assert.ok(p1.body.nextCursor);
    const p2 = await search({ person: who, limit: 4, cursor: p1.body.nextCursor });
    assert.equal(p2.body.items.length, 2);
    assert.equal(p2.body.total, null);
    assert.equal(p2.body.nextCursor, null);
    assert.equal(await prisma.auditLog.count({ where: { action: "audit.viewed", createdAt: { gte: sinceP1 } } }), 1, "page 2 writes no viewed row (audit F-05)");
    const all = [...p1.body.items, ...p2.body.items] as Item[];
    assert.equal(new Set(all.map((i) => i.id)).size, 6);
    assert.deepEqual(all.map((i) => i.action).slice(0, 4), ["p.4", "p.3", "p.2", "p.1"]);
    for (const other of [{ person: who, action: "p." }, { person: who, from: "2002-05-05" }, { person: who, to: "2002-05-06" }, { person: who.slice(0, 8) }]) {
      assert.equal((await search({ ...other, cursor: p1.body.nextCursor })).body.message, "CURSOR_MISMATCH", JSON.stringify(other));
    }
  });

  it("no filters: newest first across all rows, same row shape as GET plus actor fields", async () => {
    const who = randomUUID();
    await log("x.one", who);
    const res = await search({});
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "all");
    assert.ok(res.body.total >= 1);
    const rows = res.body.items as Item[];
    assert.ok(rows.length <= 50);
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].createdAt >= rows[i].createdAt);
    const get = (await admin.get("/api/admin/audit")).body as Record<string, unknown>[];
    assert.ok(!("actorName" in get[0]), "GET unchanged");
  });

  it("writes one audit.viewed row per search (like GET), with no filter values", async () => {
    const who = randomUUID();
    await log("leave.requested", who);
    const since = new Date();
    const res = await search({ person: who, action: "leave.", from: "2001-01-01", to: "2030-01-01" });
    assert.equal(res.status, 200);
    const rows = await prisma.auditLog.findMany({ where: { action: "audit.viewed", createdAt: { gte: since } } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actorId, adminId);
    assert.equal(rows[0].target, null);
    assert.deepEqual(rows[0].details, {});
    assert.ok(!JSON.stringify(rows[0]).includes(who));
    // a rejected request writes nothing
    const n = await prisma.auditLog.count();
    assert.equal((await search({ person: "short" })).status, 400);
    assert.equal(await prisma.auditLog.count(), n);
  });

  it("validates the body at the boundary", async () => {
    const msg = async (body: unknown) => { const res = await search(body); assert.equal(res.status, 400, JSON.stringify(body)); return res.body.message; };
    assert.equal(await msg({ person: "1234567" }), "BAD_PERSON");
    assert.equal(await msg({ person: 12345678 }), "BAD_PERSON");
    assert.equal(await msg({ person: "x".repeat(65) }), "BAD_PERSON");
    for (const from of ["2001-13-01", "2001-02-30", "2001-1-1", "x", 5, "2001-03-05T00:00", "0001-01-01", "9999-12-31"]) assert.equal(await msg({ from }), "BAD_DATE", String(from));
    assert.equal(await msg({ to: "20010305" }), "BAD_DATE");
    assert.equal(await msg({ from: "2001-03-06", to: "2001-03-05" }), "BAD_DATE");
    assert.equal(await msg({ action: 5 }), "BAD_ACTION");
    const nul = String.fromCharCode(0);
    // a NUL anywhere in a body is refused before the route (setup-app.ts, audit B-5), still with 400
    assert.equal(await msg({ person: "abcdefgh" + nul }), "NUL_CHARACTER");
    assert.equal(await msg({ action: "request" + nul }), "NUL_CHARACTER");
    assert.equal(await msg({ action: "a".repeat(101) }), "BAD_ACTION");
    assert.equal(await msg({ cursor: "" }), "BAD_CURSOR");
    assert.equal(await msg({ cursor: "nope" }), "BAD_CURSOR");
    assert.equal(await msg({ limit: 0 }), "BAD_LIMIT");
    assert.equal(await msg({ limit: 101 }), "BAD_LIMIT");
    assert.equal(await msg({ q: 5 }), "BAD_QUERY");
    // empty / null filters mean "not set"
    assert.equal((await search({ person: null, action: "", from: null, to: "" })).status, 200);
  });

  it("one metric per request (list audit, no text mode) without any filter value", async () => {
    const who = randomUUID();
    const lines: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    try { await search({ person: who, action: "secret.action", from: "2003-03-03" }); await search({ person: "bad" }); } finally { console.log = orig; }
    const metrics = lines.filter((l) => l.includes("search.metrics")).map((l) => JSON.parse(l));
    assert.deepEqual(metrics.map((m) => [m.list, m.mode, m.status]), [["audit", "none", 200], ["audit", "none", 400]]);
    assert.ok(!lines.join("\n").match(new RegExp(`${who}|secret.action|2003-03-03`)));
  });

  it("a customer and a technician get 403", async () => {
    const c = await customerAgent(app);
    const t = await signUpTechnician(app, "s6.forbid@example.test");
    for (const who of [c.agent, t]) assert.equal((await who.post("/api/admin/audit/search").set("Origin", ORIGIN).send({})).status, 403);
  });
});
