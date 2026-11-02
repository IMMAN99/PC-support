import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, createRequest, customerAgent, makeApp, ORIGIN, prisma, resetAll, resetRequests, signUpTechnician, type Agent } from "./helpers.js";

// Part S Task 4 (spec §2 S-1, §6, §8, §9): POST /api/admin/requests/search.
const ZWSP = String.fromCharCode(0x200b);
type Item = { id: string; code: string; assignee: unknown; unclaimedAlert: boolean };

describe("admin request search (S-1)", () => {
  let app: INestApplication;
  let admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); await prisma.$disconnect(); });
  beforeEach(async () => { await resetRequests(); await resetAll(); admin = (await adminWithTotp(app)).agent; });

  const search = (body: unknown) => admin.post("/api/admin/requests/search").set("Origin", ORIGIN).send(body as object);
  const codes = async (body: unknown) => {
    const res = await search(body);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (res.body.items as Item[]).map((i) => i.code).sort();
  };
  /** A customer with a username and one request in the given name / mobile. */
  async function make(name: string, phone: string, username?: string, overrides: Record<string, unknown> = {}) {
    const c = await customerAgent(app);
    if (username) await prisma.user.update({ where: { id: c.userId }, data: { username: username.toLowerCase(), displayUsername: username } });
    const r = await createRequest(app, { name, ...overrides }, c);
    // The request copies the customer's own mobile; the trigger rebuilds searchText from the one set here.
    return prisma.serviceRequest.update({ where: { id: r.id }, data: { customerPhone: phone } });
  }

  it("finds by part of the customer name, Arabic «ي» for «ی», and either digit script for the mobile", async () => {
    const ali = await make("علی رضایی", "09121112233");
    const sara = await make("سارا محمدی", "09124445566");
    assert.deepEqual(await codes({ q: "رضا" }), [ali.code]);
    assert.deepEqual(await codes({ q: "علي" }), [ali.code]);
    assert.deepEqual(await codes({ q: "۰۹۱۲۴۴۴" }), [sara.code]);
    assert.deepEqual(await codes({ q: "0912444" }), [sara.code]);
    assert.deepEqual(await codes({ q: "۰۹۱۲" }), [ali.code, sara.code].sort());
    assert.deepEqual(await codes({ q: "0912" }), [ali.code, sara.code].sort());
  });

  it("finds by the customer's username, in any case and with Arabic letters", async () => {
    const r = await make("مشتری یک", "09120000001", "Sara_Karimi");
    await make("مشتری دو", "09120000002", "other_user");
    assert.deepEqual(await codes({ q: "sara_karimi" }), [r.code]);
    assert.deepEqual(await codes({ q: "SARA_KARIMI" }), [r.code]);
    const arabic = await make("مشتری سه", "09120000003", "كريم_ي");
    assert.deepEqual(await codes({ q: "کریم_ی" }), [arabic.code]);
  });

  it("finds the request code from the whole code, the tail and the number part", async () => {
    const r = await make("مشتری", "09120000004");
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { code: "PC-1405-912" } });
    for (const q of ["pc-1405-912", "PC-1405-912", "1405-912", "1405"]) assert.deepEqual(await codes({ q }), ["PC-1405-912"], q);
  });

  it("combines status, type and q with AND", async () => {
    const a = await make("علی رضایی", "09121110001");
    const b = await make("علی احمدی", "09121110002", undefined, { type: "onsite", category: "ارتقای SSD", description: "", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" });
    await prisma.serviceRequest.update({ where: { id: b.id }, data: { status: "resolved" } });
    assert.deepEqual(await codes({ q: "علی" }), [a.code, b.code].sort());
    assert.deepEqual(await codes({ q: "علی", status: "new" }), [a.code]);
    assert.deepEqual(await codes({ q: "علی", type: "onsite" }), [b.code]);
    assert.deepEqual(await codes({ q: "علی", status: "resolved", type: "onsite" }), [b.code]);
    assert.deepEqual(await codes({ q: "علی", status: "resolved", type: "remote" }), []);
    assert.deepEqual(await codes({ status: "resolved" }), [b.code]);
  });

  it("returns the GET row shape and the engine's order (newest first)", async () => {
    const old = await make("علی یک", "09121110011");
    await prisma.serviceRequest.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    const fresh = await make("علی دو", "09121110012");
    const res = await search({ q: "علی" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items.map((i: Item) => i.code), [fresh.code, old.code]);
    assert.equal(res.body.mode, "exact");
    assert.equal(res.body.total, 2);
    assert.equal(res.body.nextCursor, null);
    const get = (await admin.get("/api/admin/requests")).body as Item[];
    assert.deepEqual(res.body.items, get.filter((g) => g.code !== undefined && [fresh.code, old.code].includes(g.code)));
  });

  it("q absent or null is list mode: the same first 50 ids as GET, then paging", async () => {
    for (let i = 0; i < 3; i++) await make(`مشتری ${i}`, `0912333000${i}`);
    for (const body of [{}, { q: null }]) {
      const res = await search(body);
      assert.equal(res.body.mode, "all");
      const get = (await admin.get("/api/admin/requests")).body as Item[];
      assert.deepEqual(res.body.items, get.slice(0, 50));
    }
    const p1 = await search({ limit: 2 });
    assert.equal(p1.body.items.length, 2);
    assert.ok(p1.body.nextCursor);
    const p2 = await search({ limit: 2, cursor: p1.body.nextCursor });
    assert.equal(p2.body.items.length, 1);
    assert.equal(p2.body.total, null);
    assert.equal((await search({ cursor: p1.body.nextCursor, status: "new" })).body.message, "CURSOR_MISMATCH");
  });

  it("a request whose personal data was erased is found by its code only", async () => {
    const r = await make("علی رضایی", "09121112233", "erased_user");
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerName: null, customerPhone: null, personalDataErasedAt: new Date() } });
    assert.deepEqual(await codes({ q: r.code }), [r.code]);
    for (const q of ["رضایی", "09121112233", "erased_user"]) assert.deepEqual(await codes({ q }), [], q);
  });

  it("validates the body at the boundary", async () => {
    const msg = async (body: unknown) => { const res = await search(body); assert.equal(res.status, 400); return res.body.message; };
    assert.equal(await msg({ q: 5 }), "BAD_QUERY");
    assert.equal(await msg({ q: "" }), "EMPTY_QUERY");
    assert.equal(await msg({ q: "a" }), "TOO_SHORT");
    assert.equal(await msg({ q: "a b c d e f" }), "TOO_MANY_WORDS");
    assert.equal(await msg({ q: "x".repeat(101) }), "QUERY_TOO_LONG");
    assert.equal(await msg({ cursor: "" }), "BAD_CURSOR");
    assert.equal(await msg({ cursor: 7 }), "BAD_CURSOR");
    assert.equal(await msg({ cursor: "not-a-cursor" }), "BAD_CURSOR");
    assert.equal(await msg({ limit: "5" }), "BAD_LIMIT");
    assert.equal(await msg({ limit: 0 }), "BAD_LIMIT");
    assert.equal(await msg({ limit: 101 }), "BAD_LIMIT");
    assert.equal(await msg({ status: "nope" }), "UNKNOWN_STATUS");
    assert.equal(await msg({ type: "nope" }), "UNKNOWN_TYPE");
  });

  it("a query of only U+200B is EMPTY_QUERY and no SQL runs", async () => {
    const db = prisma as unknown as Record<string, (...a: unknown[]) => unknown>;
    const names = ["$queryRaw", "$queryRawUnsafe", "$executeRaw", "$executeRawUnsafe", "$transaction"];
    const saved = names.map((n) => db[n]);
    let calls = 0;
    const model = prisma.serviceRequest as unknown as Record<string, (...a: unknown[]) => unknown>;
    const findMany = model.findMany;
    names.forEach((n, i) => { db[n] = (...a) => { calls++; return saved[i].apply(prisma, a); }; });
    model.findMany = (...a) => { calls++; return findMany.apply(prisma.serviceRequest, a); };
    try {
      const res = await search({ q: ZWSP });
      assert.equal(res.status, 400);
      assert.equal(res.body.message, "EMPTY_QUERY");
      assert.equal(calls, 0, "no query reached the database");
      const ok = await search({ q: "abcd" }); // the spy does see a real search
      assert.equal(ok.status, 200);
      assert.ok(calls > 0);
    } finally {
      names.forEach((n, i) => { db[n] = saved[i]; });
      model.findMany = findMany;
    }
  });

  it("writes no audit row and logs the query nowhere; records one metric per request without the text", async () => {
    await make("علی رضایی", "09121112233", "secret_user");
    const before = await prisma.auditLog.count();
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    try {
      await search({ q: "09121112233" });
      await search({ q: "secret_user x" });
      await search({ q: ZWSP });
    } finally { console.log = log; }
    assert.equal(await prisma.auditLog.count(), before);
    const metrics = lines.filter((l) => l.includes("search.metrics")).map((l) => JSON.parse(l));
    assert.equal(metrics.length, 3);
    assert.deepEqual(metrics.map((m) => [m.list, m.mode, m.status, m.page]), [["requests", "exact", 200, 1], ["requests", "exact", 200, 1], ["requests", "none", 400, 1]]);
    assert.equal(metrics[0].digitsOnly, true);
    assert.equal(metrics[1].words, 2);
    assert.ok(!lines.join("\n").match(/09121112233|secret_user/), "no query text in any log line");
  });

  it("records page 2 when a cursor is sent", async () => {
    for (let i = 0; i < 3; i++) await make(`مشتری ${i}`, `0912333000${i}`);
    const p1 = await search({ limit: 2 });
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    try { await search({ limit: 2, cursor: p1.body.nextCursor }); } finally { console.log = log; }
    assert.equal(JSON.parse(lines.find((l) => l.includes("search.metrics"))!).page, 2);
  });

  it("a customer without TOTP and a technician get 403", async () => {
    const c = await customerAgent(app);
    assert.equal((await c.agent.post("/api/admin/requests/search").set("Origin", ORIGIN).send({})).status, 403);
    const t = await signUpTechnician(app, "s1req@example.test");
    assert.equal((await t.post("/api/admin/requests/search").set("Origin", ORIGIN).send({})).status, 403);
  });
});
