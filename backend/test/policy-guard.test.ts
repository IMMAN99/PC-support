import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Controller, Get, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AppModule } from "../src/app.module.js";
import { setupApp } from "../src/setup-app.js";
import { AdminOnly } from "../src/auth/admin-only.decorator.js";
import { Roles } from "@thallesp/nestjs-better-auth";
import { adminWithTotp, approvedTechnician, createAdmin, createRequest, type Agent, makeApp, ORIGIN, PASSWORD, prisma, resetAll,
  resetRequests, signIn } from "./helpers.js";

const MD_200 = ["/api/admin/audit", "/api/admin/search-stats", "/api/dev/outbox", "/api/admin/applications", "/api/admin/leave",
  "/api/admin/change-requests", "/api/admin/admins", "/api/admin/requests", "/api/admin/technicians"];

describe("policy guard on staff routes", () => {
  let app: INestApplication;
  let md: Agent, dispatcher: Agent;
  let dispatcherId: string;

  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    md = (await adminWithTotp(app, "md@example.test")).agent;
    dispatcher = (await adminWithTotp(app, "dispatch@example.test")).agent;
    dispatcherId = (await prisma.user.findUniqueOrThrow({ where: { email: "dispatch@example.test" } })).id;
    await prisma.staffRoleGrant.deleteMany({ where: { userId: dispatcherId } });
    await prisma.staffRoleGrant.create({ data: { userId: dispatcherId, role: "dispatcher", grantedBy: "test", reason: "test" } });
  });
  after(async () => { await app.close(); });

  it("a dispatcher-only staff user gets 403 POLICY_DENIED:no-rule on GET /api/admin/applications", async () => {
    const res = await dispatcher.get("/api/admin/applications");
    assert.equal(res.status, 403);
    assert.equal(res.body.message, "POLICY_DENIED:no-rule");
    assert.equal((await dispatcher.get("/api/admin/requests")).status, 200);
  });

  it("the head of operations opens an application without its documents and can't decide it", async () => {
    const t = await approvedTechnician(app, md, `ops-app-${Date.now()}@example.test`);
    const id = (await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: t.userId } })).id;
    const ops = (await adminWithTotp(app, "ops@example.test")).agent;
    const opsId = (await prisma.user.findUniqueOrThrow({ where: { email: "ops@example.test" } })).id;
    await prisma.staffRoleGrant.deleteMany({ where: { userId: opsId } });
    await prisma.staffRoleGrant.create({ data: { userId: opsId, role: "head_of_ops", grantedBy: "test", reason: "test" } });
    const seen = await ops.get(`/api/admin/applications/${id}`), full = await md.get(`/api/admin/applications/${id}`);
    assert.deepEqual([seen.status, seen.body.user.id, seen.body.documents], [200, t.userId, []]);
    assert.ok(full.body.documents.length > 0);
    assert.equal((await ops.get(`/api/admin/documents/${full.body.documents[0].id}`)).status, 403);
    assert.equal((await ops.post(`/api/admin/applications/${id}/suspend`).set("Origin", ORIGIN).send({ reason: "دلیل" })).status, 403);
    assert.equal((await ops.post(`/api/admin/technicians/${t.userId}/senior`).set("Origin", ORIGIN).send({ isSenior: true })).status, 204);
  });

  it("an md admin gets 200 on every staff list route", async () => {
    for (const url of MD_200) assert.equal((await md.get(url)).status, 200, url);
  });

  it("an admin with TOTP off gets TOTP_REQUIRED, not POLICY_DENIED", async () => {
    await createAdmin("nototp@example.test", "No Totp", PASSWORD);
    const plain = (await signIn(app, "nototp@example.test")).agent;
    const res = await plain.get("/api/admin/applications");
    assert.equal(res.status, 403);
    assert.equal(res.body.message, "TOTP_REQUIRED");
  });

  it("an admin with md doing technician work still claims a queue request", async () => {
    await approvedTechnician(app, md, "tech@example.test");
    const r = await createRequest(app);
    const res = await md.post(`/api/queue/${r.id}/claim`).set("Origin", ORIGIN).send({});
    assert.equal(res.body.status, "assigned");
  });

  it("an admin without the technician-work role can't see the queue, claim, or be given a request", async () => {
    const r = await createRequest(app);
    const onsite = await createRequest(app, { type: "onsite", visitChoice: "office" });
    const res = await dispatcher.post(`/api/queue/${r.id}/claim`).set("Origin", ORIGIN).send({});
    assert.deepEqual([res.status, res.body.message], [403, "POLICY_DENIED:no-rule"]);
    assert.equal((await dispatcher.get("/api/queue")).status, 403);
    assert.equal((await dispatcher.post("/api/presence/heartbeat").set("Origin", ORIGIN).send({ available: true })).status, 403); // nor counts as online
    const given = await md.post(`/api/admin/requests/${r.id}/assign`).set("Origin", ORIGIN).send({ technicianId: dispatcherId });
    assert.deepEqual([given.status, given.body.message], [409, "NOT_AN_APPROVED_TECHNICIAN"]);
    const listed = async () => [await md.get("/api/admin/technicians"), await md.get("/api/admin/onsite/technicians")].map((x) => (x.body as { id: string }[]).some((u) => u.id === dispatcherId));
    assert.deepEqual(await listed(), [false, false]);

    await prisma.staffRoleGrant.create({ data: { userId: dispatcherId, role: "technician_work", grantedBy: "test", reason: "test" } });
    assert.deepEqual(await listed(), [true, true]);
    assert.equal((await dispatcher.get("/api/queue")).status, 200);
    assert.equal((await dispatcher.post(`/api/queue/${r.id}/claim`).set("Origin", ORIGIN).send({})).status, 200);
    await prisma.serviceRequest.deleteMany({ where: { id: { in: [r.id, onsite.id] } } });
    await prisma.staffRoleGrant.deleteMany({ where: { userId: dispatcherId, role: "technician_work" } });
  });

  it("staff without requests.view_all are refused a request's details; without requests.cancel, cancelling it", async () => {
    const r = await createRequest(app);
    const { agent: support } = await adminWithTotp(app, "support@example.test");
    const supportId = (await prisma.user.findUniqueOrThrow({ where: { email: "support@example.test" } })).id;
    await prisma.staffRoleGrant.deleteMany({ where: { userId: supportId } });
    await prisma.staffRoleGrant.create({ data: { userId: supportId, role: "support", grantedBy: "test", reason: "test" } });
    assert.equal((await support.get(`/api/requests/${r.id}`)).status, 200);
    const cancel = await support.post(`/api/requests/${r.id}/move`).set("Origin", ORIGIN).send({ to: "cancelled", reason: "تست لغو" });
    assert.deepEqual([cancel.status, cancel.body.message], [403, "POLICY_DENIED:no-rule"]);
    await prisma.staffRoleGrant.deleteMany({ where: { userId: supportId } });
    const view = await support.get(`/api/requests/${r.id}`);
    assert.deepEqual([view.status, view.body.message], [403, "POLICY_DENIED:no-rule"]);
  });

  it("removing the md grant refuses the next request from the same session", async () => {
    const { agent } = await adminWithTotp(app, "stale@example.test");
    const id = (await prisma.user.findUniqueOrThrow({ where: { email: "stale@example.test" } })).id;
    assert.equal((await agent.get("/api/admin/audit")).status, 200);
    await prisma.staffRoleGrant.deleteMany({ where: { userId: id } });
    const res = await agent.get("/api/admin/audit");
    assert.equal(res.status, 403);
    assert.equal(res.body.message, "POLICY_DENIED:no-rule");
  });
});

@Controller("admin/unguarded-probe")
@AdminOnly()
class UnguardedProbeController {
  @Get()
  probe() { return {}; }
}

@Controller("/admin/slash-probe")
@AdminOnly()
class SlashProbeController {
  @Get()
  probe() { return {}; }
}

@Controller()
class MethodPathProbeController {
  @Get("admin/method-probe")
  @Roles(["admin"])
  probe() { return {}; }
}

describe("policy coverage check", () => {
  for (const [name, ctrl] of [["SlashProbeController", SlashProbeController], ["MethodPathProbeController", MethodPathProbeController]] as const) {
    it(`also catches ${name}`, async () => {
      const mod = await Test.createTestingModule({ imports: [AppModule], controllers: [ctrl] }).compile();
      const probe = mod.createNestApplication({ bodyParser: false });
      assert.throws(() => setupApp(probe), new RegExp(`${name}\\.probe`));
      await probe.close();
    });
  }

  it("the app refuses to start when an /api/admin route has no @Can", async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule], controllers: [UnguardedProbeController] }).compile();
    const probe = mod.createNestApplication({ bodyParser: false });
    assert.throws(() => setupApp(probe), /UnguardedProbeController\.probe/);
    await probe.close();
    await prisma.$disconnect();
  });
});
