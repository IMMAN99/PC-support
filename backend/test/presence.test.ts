import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, approvedTechnician, type Agent, makeApp, ORIGIN, prisma, request, resetAll, signIn,
  submittedTechnician } from "./helpers.js";

describe("technician presence (S5)", () => {
  let app: INestApplication;
  let admin: Agent;
  const online = async () => {
    const r = await request(app.getHttpServer()).get("/api/presence");
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body), ["online"], "the public answer is a number only");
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
    assert.equal((await beat(t.agent, true)).status, 403, "and can't send heartbeats");
  });

  it("refuses writes from untrusted browser origins and sends hardening headers (S6)", async () => {
    const t = await approvedTechnician(app, admin, "p4@example.test");
    const evil = await t.agent.post("/api/presence/heartbeat").set("Origin", "https://evil.example").send({ available: true });
    assert.equal(evil.status, 403);
    assert.equal(evil.body.message, "ORIGIN_NOT_ALLOWED");
    assert.equal((await t.agent.post("/api/presence/heartbeat").set("Origin", "http://127.0.0.1:8899").send({ available: false })).status, 200);
    assert.equal((await t.agent.post("/api/presence/heartbeat").send({ available: false })).status, 200, "no Origin (not a browser) is allowed");
    const anon = await request(app.getHttpServer()).post("/api/requests").set("Origin", "null").send({});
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
    await signIn(app, "p3@example.test");
    assert.equal(await online(), 0, "a new sign-in resets to away (Q-S5-2)");
    assert.equal((await t.agent.get("/api/presence/me")).body.available, false);
  });
});
