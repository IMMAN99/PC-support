import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Controller, Get, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AppModule } from "../src/app.module.js";
import { setupApp } from "../src/setup-app.js";
import { AdminOnly } from "../src/auth/admin-only.decorator.js";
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

describe("policy coverage check", () => {
  it("the app refuses to start when an /api/admin route has no @Can", async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule], controllers: [UnguardedProbeController] }).compile();
    const probe = mod.createNestApplication({ bodyParser: false });
    assert.throws(() => setupApp(probe), /UnguardedProbeController\.probe/);
    await probe.close();
    await prisma.$disconnect();
  });
});
