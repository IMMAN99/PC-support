import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, approvedTechnician, type Agent, makeApp, ORIGIN, prisma, request, resetAll, signInFull,
  submittedTechnician, withHumanCheck } from "./helpers.js";

describe("technician presence (S5)", () => {
  let app: INestApplication;
  let admin: Agent;
  const online = async () => {
    const r = await request(app.getHttpServer()).get("/api/presence");
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body), ["online", "freeNow", "urgentFeeCredits", "urgentMinutes", "visitFeeCredits", "creditToman", "officeClosedDays", "officeClosesEarly"]);
    const { officeClosedDays, officeClosesEarly, ...numbers } = r.body;
    assert.ok(Object.values(numbers).every((v) => typeof v === "number") && Array.isArray(officeClosedDays) && typeof officeClosesEarly === "object", "the public answer is numbers and dates only");
    return r.body.online as number;
  };
  const beat = (a: Agent, available: unknown) => a.post("/api/presence/heartbeat").set("Origin", ORIGIN).send({ available });

  before(async () => {
    app = await makeApp();
    await resetAll();
    admin = (await adminWithTotp(app)).agent;
  });
  after(async () => { await app.close(); });

  it("counts only approved technicians who switched to available and sent a fresh heartbeat", async () => {
    assert.equal(await online(), 0);
    const t = await approvedTechnician(app, admin, "p1@example.test");
    assert.equal((await t.agent.get("/api/presence/me")).body.available, false, "starts as away");
    assert.equal(await online(), 0);
    assert.equal((await beat(t.agent, true)).status, 200);
    assert.equal(await online(), 1);
    assert.equal((await beat(t.agent, false)).status, 200);
    assert.equal(await online(), 0, "away is not online");
    assert.equal((await beat(t.agent, "yes")).status, 400);

    await beat(t.agent, true);
    await prisma.technicianPresence.update({ where: { userId: t.userId }, data: { lastSeenAt: new Date(Date.now() - 121_000) } });
    assert.equal(await online(), 0, "no heartbeat for over 2 minutes");
    await beat(t.agent, true);
    assert.equal(await online(), 1);

    await admin.post(`/api/admin/applications/${t.applicationId}/suspend`).set("Origin", ORIGIN).send({ reason: "آزمایش" });
    assert.equal(await online(), 0, "suspended technicians drop out at once");
    assert.equal((await beat(t.agent, true)).status, 401, "and can't send heartbeats (the session ended with the suspension)");
  });

  it("refuses writes from untrusted browser origins and sends hardening headers (S6)", async () => {
    const t = await approvedTechnician(app, admin, "p4@example.test");
    const evil = await t.agent.post("/api/presence/heartbeat").set("Origin", "https://evil.example").send({ available: true });
    assert.equal(evil.status, 403);
    assert.equal(evil.body.message, "ORIGIN_NOT_ALLOWED");
    assert.equal(evil.headers["cache-control"], "no-store", "the refusal is not cached either");
    assert.equal((await t.agent.post("/api/presence/heartbeat").set("Origin", "http://127.0.0.1:8899").send({ available: false })).status, 200);
    assert.equal((await t.agent.post("/api/presence/heartbeat").send({ available: false })).status, 200, "no Origin (not a browser) is allowed");
    const anon = await withHumanCheck(request(app.getHttpServer()).post("/api/requests")).set("Origin", "null").send({});
    assert.equal(anon.status, 403);
    const get = await request(app.getHttpServer()).get("/api/presence").set("Origin", "https://evil.example");
    assert.equal(get.status, 200, "reads are not affected");
    assert.equal(get.headers["x-content-type-options"], "nosniff");
    assert.equal(get.headers["x-powered-by"], undefined);
  });

  it("refuses heartbeats from unapproved accounts and starts as away at every sign-in", async () => {
    const s = await submittedTechnician(app, "p2@example.test");
    assert.equal((await beat(s.agent, true)).status, 403);
    assert.equal(await online(), 0);

    const t = await approvedTechnician(app, admin, "p3@example.test");
    await beat(t.agent, true);
    assert.equal(await online(), 1);
    await signInFull(app, "p3@example.test");
    assert.equal(await online(), 0, "a new sign-in resets to away (Q-S5-2)");
    assert.equal((await t.agent.get("/api/presence/me")).body.available, false);
  });

  it("approved leave: no availability, not counted online, onLeaveUntil shown, works again after the window (T-6)", async () => {
    const t = await approvedTechnician(app, admin, "p5@example.test");
    assert.equal((await beat(t.agent, true)).status, 200);
    assert.equal(await online(), 1);
    const leave = await prisma.leaveRequest.create({ data: { technicianId: t.userId, startsAt: new Date(Date.now() - 3_600_000), hours: 2, status: "approved" } });
    const until = new Date(leave.startsAt.getTime() + 2 * 3_600_000);

    assert.equal(await online(), 0, "stored available=true is ignored during leave");
    const me = (await t.agent.get("/api/presence/me")).body;
    assert.deepEqual(me, { available: false, onLeaveUntil: until.toISOString() });

    await prisma.technicianPresence.update({ where: { userId: t.userId }, data: { available: true } });
    const blocked = await beat(t.agent, true);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.message, "ON_LEAVE");
    assert.equal((await prisma.technicianPresence.findUniqueOrThrow({ where: { userId: t.userId } })).available, false, "stored as away");
    assert.equal((await beat(t.agent, false)).status, 200, "switching off is always fine");

    // pending leave and other people's leave change nothing
    await prisma.leaveRequest.update({ where: { id: leave.id }, data: { status: "pending" } });
    assert.equal((await beat(t.agent, true)).status, 200);
    assert.deepEqual((await t.agent.get("/api/presence/me")).body, { available: true, onLeaveUntil: null });
    assert.equal(await online(), 1);

    // window over: leave ended an hour ago
    await prisma.leaveRequest.update({ where: { id: leave.id }, data: { status: "approved", startsAt: new Date(Date.now() - 3 * 3_600_000) } });
    assert.equal((await beat(t.agent, true)).status, 200);
    assert.equal(await online(), 1);
    assert.equal((await t.agent.get("/api/presence/me")).body.onLeaveUntil, null);
  });

  it("an early end (endedAt) frees the technician at once: heartbeat 200, counted online, onLeaveUntil null", async () => {
    const t = await approvedTechnician(app, admin, "p6@example.test");
    const base = await online(); // earlier tests leave technicians online
    const leave = await prisma.leaveRequest.create({ data: { technicianId: t.userId, startsAt: new Date(Date.now() - 3_600_000), hours: 5, status: "approved" } });
    assert.equal((await beat(t.agent, true)).status, 409);
    assert.equal(await online(), base);
    await prisma.leaveRequest.update({ where: { id: leave.id }, data: { endedAt: new Date(Date.now() - 1000), endDecision: "approved" } });
    assert.equal((await t.agent.get("/api/presence/me")).body.onLeaveUntil, null);
    assert.equal((await beat(t.agent, true)).status, 200);
    assert.equal(await online(), base + 1, "SQL uses the early end");
    // an end in the future still counts as on leave
    await prisma.leaveRequest.update({ where: { id: leave.id }, data: { endedAt: new Date(Date.now() + 600_000) } });
    await prisma.technicianPresence.update({ where: { userId: t.userId }, data: { available: true } });
    assert.equal(await online(), base);
    assert.equal((await beat(t.agent, true)).status, 409);
  });
});

describe("online count cache (C-16)", () => {
  it("two calls within 10 s run one query; a later call runs another", async () => {
    const { cachedOnlineCount, resetOnlineCache } = await import("../src/presence/presence.controller.js");
    const { config } = await import("../src/config.js");
    const saved = config.presenceCacheMs;
    config.presenceCacheMs = 10_000;
    resetOnlineCache();
    let queries = 0;
    const count = async () => ++queries;
    try {
      assert.equal(await cachedOnlineCount(1_000, count), 1);
      assert.equal(await cachedOnlineCount(10_999, count), 1, "served from memory");
      assert.equal(queries, 1);
      assert.equal(await cachedOnlineCount(11_000, count), 2, "expired after 10 s");
    } finally { config.presenceCacheMs = saved; resetOnlineCache(); }
  });

  it("a technician switching on or off shows in the count at once, cache or not", async () => {
    const { config } = await import("../src/config.js");
    const { resetOnlineCache } = await import("../src/presence/presence.controller.js");
    const app = await makeApp();
    const saved = config.presenceCacheMs;
    try {
      await resetAll();
      const admin = (await adminWithTotp(app)).agent;
      config.presenceCacheMs = 60_000;
      resetOnlineCache();
      const online = async () => (await request(app.getHttpServer()).get("/api/presence")).body.online as number;
      assert.equal(await online(), 0);
      const beat = (available: boolean) => admin.post("/api/presence/heartbeat").set("Origin", ORIGIN).send({ available });
      assert.equal((await beat(true)).status, 200);
      assert.equal(await online(), 1, "switched on: counted without waiting for the cache");
      assert.equal((await beat(true)).status, 200);
      assert.equal(await online(), 1);
      assert.equal((await beat(false)).status, 200);
      assert.equal(await online(), 0, "switched off: gone at once");
    } finally { config.presenceCacheMs = saved; resetOnlineCache(); await app.close(); }
  });
});
