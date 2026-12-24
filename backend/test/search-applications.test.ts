import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, customerAgent, makeApp, ORIGIN, prisma, resetAll, signUpTechnician, type Agent } from "./helpers.js";

// Part S Task 5 (spec §2 S-2, §13): POST /api/admin/applications/search and POST /api/admin/people/search.
type Item = { id: string; status: string; user: { id: string; name: string; email: string; isSenior: boolean } };
type Person = { id: string; name: string; role: string | null; username: string | null };

describe("admin application search (S-2) and people picker", () => {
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

  const search = (body: unknown) => admin.post("/api/admin/applications/search").set("Origin", ORIGIN).send(body as object);
  const picker = (body: unknown) => admin.post("/api/admin/people/search").set("Origin", ORIGIN).send(body as object);
  const ids = async (body: unknown) => {
    const res = await search(body);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (res.body.items as Item[]).map((i) => i.user.id).sort();
  };
  /** A technician with an application; name and mobile are set directly (the trigger rebuilds searchText). */
  async function tech(email: string, name: string, phone: string) {
    await signUpTechnician(app, email);
    return prisma.user.update({ where: { email }, data: { name, phoneNumber: phone } });
  }

  it("finds an application by name, email, username and mobile (either digit script)", async () => {
    const ali = await tech("ali.rezaei@example.test", "علی رضایی", "09121112233");
    const sara = await tech("sara.k@example.test", "سارا کریمی", "09124445566");
    assert.deepEqual(await ids({ q: "رضا" }), [ali.id]);
    assert.deepEqual(await ids({ q: "علي" }), [ali.id]);
    assert.deepEqual(await ids({ q: "ALI.REZAEI@example" }), [ali.id]);
    assert.deepEqual(await ids({ q: ali.username! }), [ali.id]);
    assert.deepEqual(await ids({ q: "۰۹۱۲۴۴۴" }), [sara.id]);
    assert.deepEqual(await ids({ q: "0912444" }), [sara.id]);
    assert.deepEqual(await ids({ q: "0912" }), [ali.id, sara.id].sort());
  });

  it("a customer and an admin whose names match are absent (eligibility from the application table)", async () => {
    const t = await tech("tech.match@example.test", "مجید نمونه", "09125550001");
    const c = await customerAgent(app);
    await prisma.user.update({ where: { id: c.userId }, data: { name: "مجید مشتری" } });
    await prisma.user.update({ where: { id: adminId }, data: { name: "مجید مدیر" } });
    assert.deepEqual(await ids({ q: "مجید" }), [t.id]);
    assert.deepEqual(await ids({ q: c.phone }), []);
  });

  it("empty q: the same ids as GET with the same status filter, and the GET row shape", async () => {
    await tech("a1@example.test", "یک", "09125550011");
    const b = await tech("a2@example.test", "دو", "09125550012");
    await prisma.technicianApplication.update({ where: { userId: b.id }, data: { status: "submitted", submittedAt: new Date() } });
    for (const status of [undefined, "submitted", "draft", "contact_unverified"]) {
      const qs = status ? `?status=${status}` : "";
      const get = (await admin.get(`/api/admin/applications${qs}`)).body as Item[];
      for (const body of [{ status }, { q: null, status }]) {
        const res = await search(body);
        assert.equal(res.status, 200);
        assert.equal(res.body.mode, "all");
        assert.deepEqual((res.body.items as Item[]).map((i) => i.id).sort(), get.map((i) => i.id).sort(), String(status));
        for (const item of res.body.items as Item[]) assert.deepEqual(item, get.find((g) => g.id === item.id));
      }
    }
  });

  it("status needs_action means submitted and under_review, in GET and in the search (DES-01)", async () => {
    const a = await tech("na1@example.test", "یک", "09125550021");
    const b = await tech("na2@example.test", "دو", "09125550022");
    const c = await tech("na3@example.test", "سه", "09125550023");
    await prisma.technicianApplication.update({ where: { userId: a.id }, data: { status: "submitted", submittedAt: new Date() } });
    await prisma.technicianApplication.update({ where: { userId: b.id }, data: { status: "under_review" } });
    await prisma.technicianApplication.update({ where: { userId: c.id }, data: { status: "approved" } });
    assert.deepEqual(await ids({ status: "needs_action" }), [a.id, b.id].sort());
    const get = await admin.get("/api/admin/applications?status=needs_action");
    assert.equal(get.status, 200);
    assert.deepEqual((get.body as Item[]).map((i) => i.user.id).sort(), [a.id, b.id].sort());
  });

  it("GET list: the work queue keeps the OLDEST rows over the cap, decided history keeps the newest (C-18)", async () => {
    const { config } = await import("../src/config.js");
    const saved = config.adminListLimit; config.adminListLimit = 2;
    try {
      const rows: { id: string }[] = [];
      for (let i = 0; i < 4; i++) rows.push(await tech(`cap${i}@example.test`, `ظرفیت${i}`, `0912555003${i}`));
      for (let i = 0; i < 4; i++) await prisma.technicianApplication.update({ where: { userId: rows[i].id }, data: { status: "submitted", submittedAt: new Date(Date.now() - (10 - i) * 60_000) } });
      const queue = (await admin.get("/api/admin/applications?status=needs_action")).body as Item[];
      assert.deepEqual(queue.map((i) => i.user.id), [rows[0].id, rows[1].id], "oldest two, oldest first");
      for (let i = 0; i < 4; i++) await prisma.technicianApplication.update({ where: { userId: rows[i].id }, data: { status: "rejected", decidedAt: new Date() } });
      const done = (await admin.get("/api/admin/applications?status=rejected")).body as Item[];
      assert.deepEqual(done.map((i) => i.user.id), [rows[2].id, rows[3].id], "newest two");
    } finally { config.adminListLimit = saved; }
  });

  it("combines status with q, and returns newest first with total and mode", async () => {
    const a = await tech("old@example.test", "علی قدیمی", "09125550021");
    await prisma.technicianApplication.update({ where: { userId: a.id }, data: { createdAt: new Date(Date.now() - 3_600_000) } });
    const b = await tech("new@example.test", "علی جدید", "09125550022");
    await prisma.technicianApplication.update({ where: { userId: b.id }, data: { status: "submitted" } });
    const res = await search({ q: "علی" });
    assert.deepEqual(res.body.items.map((i: Item) => i.user.id), [b.id, a.id]);
    assert.equal(res.body.mode, "exact");
    assert.equal(res.body.total, 2);
    assert.equal(res.body.nextCursor, null);
    assert.deepEqual(await ids({ q: "علی", status: "submitted" }), [b.id]);
    assert.deepEqual(await ids({ q: "علی", status: "approved" }), []);
  });

  it("pages with a signed cursor bound to the search", async () => {
    for (let i = 0; i < 3; i++) await tech(`p${i}@example.test`, `کارشناس ${i}`, `0912666000${i}`);
    const p1 = await search({ limit: 2 });
    assert.equal(p1.body.items.length, 2);
    assert.ok(p1.body.nextCursor);
    const p2 = await search({ limit: 2, cursor: p1.body.nextCursor });
    assert.equal(p2.body.items.length, 1);
    assert.equal(p2.body.total, null);
    assert.equal((await search({ cursor: p1.body.nextCursor, status: "draft" })).body.message, "CURSOR_MISMATCH");
  });

  it("falls back to typo mode when nothing matches exactly", async () => {
    const t = await tech("typo@example.test", "محمدرضا", "09125550031");
    const res = await search({ q: "محمدرظا" });
    assert.equal(res.body.mode, "typo");
    assert.deepEqual(res.body.items.map((i: Item) => i.user.id), [t.id]);
  });

  it("validates the body at the boundary", async () => {
    const msg = async (body: unknown) => { const res = await search(body); assert.equal(res.status, 400); return res.body.message; };
    assert.equal(await msg({ q: 5 }), "BAD_QUERY");
    assert.equal(await msg({ q: "" }), "EMPTY_QUERY");
    assert.equal(await msg({ q: "a" }), "TOO_SHORT");
    assert.equal(await msg({ cursor: "" }), "BAD_CURSOR");
    assert.equal(await msg({ cursor: 7 }), "BAD_CURSOR");
    assert.equal(await msg({ cursor: "not-a-cursor" }), "BAD_CURSOR");
    assert.equal(await msg({ limit: "5" }), "BAD_LIMIT");
    assert.equal(await msg({ limit: 101 }), "BAD_LIMIT");
    assert.equal(await msg({ status: "nope" }), "UNKNOWN_STATUS");
  });

  it("writes no audit row; one metric per request (list applications) without the query text", async () => {
    await tech("secret@example.test", "علی رضایی", "09121112233");
    const before = await prisma.auditLog.count();
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
    try {
      await search({ q: "09121112233" });
      await search({ q: "x" });
    } finally { console.log = log; }
    assert.equal(await prisma.auditLog.count(), before);
    const metrics = lines.filter((l) => l.includes("search.metrics")).map((l) => JSON.parse(l));
    assert.deepEqual(metrics.map((m) => [m.list, m.mode, m.status, m.page]), [["applications", "exact", 200, 1], ["applications", "none", 400, 1]]);
    assert.ok(!lines.join("\n").match(/09121112233|secret@/), "no query text in any log line");
  });

  it("a customer and a technician get 403 on both routes", async () => {
    const c = await customerAgent(app);
    const t = await signUpTechnician(app, "s5forbid@example.test");
    for (const who of [c.agent, t]) {
      for (const path of ["/api/admin/applications/search", "/api/admin/people/search"]) {
        assert.equal((await who.post(path).set("Origin", ORIGIN).send({ q: "abcd" })).status, 403, path);
      }
    }
  });

  describe("people picker", () => {
    it("finds technicians, customers and admins and returns only id, name, role and username", async () => {
      const t = await tech("pick.tech@example.test", "نادر فنی", "09127770001");
      const c = await customerAgent(app);
      await prisma.user.update({ where: { id: c.userId }, data: { name: "نادر مشتری", username: "nader_c" } });
      await prisma.user.update({ where: { id: adminId }, data: { name: "نادر مدیر" } });
      const res = await picker({ q: "نادر" });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const people = res.body as Person[];
      assert.deepEqual(people.map((p) => p.id).sort(), [t.id, c.userId, adminId].sort());
      for (const p of people) assert.deepEqual(Object.keys(p).sort(), ["id", "name", "role", "username"]);
      const cust = people.find((p) => p.id === c.userId)!;
      assert.deepEqual(cust, { id: c.userId, name: "نادر مشتری", role: cust.role, username: "nader_c" });
      assert.equal(people.find((p) => p.id === adminId)!.role, "admin");
      assert.ok(!JSON.stringify(res.body).match(/example\.test|09127770001|\b0912/), "no email or mobile");
    });

    it("finds by email, username and mobile too; typo fallback; caps at 20", async () => {
      const t = await tech("find.me@example.test", "کاربر یکتا", "09127770002");
      assert.deepEqual((await picker({ q: "find.me@example" })).body.map((p: Person) => p.id), [t.id]);
      assert.deepEqual((await picker({ q: t.username })).body.map((p: Person) => p.id), [t.id]);
      // a mobile number finds its owner only when it is complete: no guessing it digit by digit
      for (const q of ["0912777", "۰۹۱۲۷۷۷", "0001", "0912777000", "0912777000x", "نادر 0912777"]) assert.deepEqual((await picker({ q })).body, [], q);
      for (const q of [t.phoneNumber!, "۰۹۱۲۷۷۷۰۰۰۱".replace("۰۰۰۱", t.phoneNumber!.slice(-4))]) assert.deepEqual((await picker({ q })).body.map((p: Person) => p.id), [t.id], q);
      const c = await customerAgent(app); // no name yet: the account carries its number there, and the picker never shows a number
      const [shown] = (await picker({ q: c.phone })).body as Person[];
      assert.deepEqual([shown.id, (shown as Person & { name: string }).name], [c.userId, `${c.phone.slice(0, 4)}***${c.phone.slice(-4)}`]);
      assert.deepEqual((await picker({ q: "کاربر یکنا" })).body.map((p: Person) => p.id), [t.id]);
      await prisma.$executeRawUnsafe(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
        SELECT 'bulk' || g, 'انبوه ' || g, 'bulk' || g || '@example.test', false, now(), now() FROM generate_series(1, 25) g`);
      assert.equal((await picker({ q: "انبوه" })).body.length, 20);
    });

    it("validates q at the boundary; absent q is an empty list; one metric per request", async () => {
      const msg = async (body: unknown) => { const res = await picker(body); assert.equal(res.status, 400); return res.body.message; };
      assert.equal(await msg({ q: 5 }), "BAD_QUERY");
      assert.equal(await msg({ q: "" }), "EMPTY_QUERY");
      assert.equal(await msg({ q: "a" }), "TOO_SHORT");
      assert.equal(await msg({ q: "a b c d e f" }), "TOO_MANY_WORDS");
      const none = await picker({});
      assert.equal(none.status, 200);
      assert.deepEqual(none.body, []);
      const lines: string[] = [];
      const log = console.log;
      console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
      try { await picker({ q: "zzzz-secret" }); await picker({ q: "x" }); } finally { console.log = log; }
      const metrics = lines.filter((l) => l.includes("search.metrics")).map((l) => JSON.parse(l));
      assert.deepEqual(metrics.map((m) => [m.list, m.mode, m.status]), [["people", "typo", 200], ["people", "none", 400]]);
      assert.ok(!lines.join("\n").includes("zzzz-secret"));
    });
  });
});
