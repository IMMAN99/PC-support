import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, createAdmin, makeApp, ORIGIN, PASSWORD, prisma, REMOTE_REQUEST, resetAll, resetRequests, signIn, signUpTechnician, withHumanCheck } from "./helpers.js";
import { giveLot, staff } from "./money-helpers.js";
import { eraseStaleApplicants } from "../src/retention/retention.js";

const send = (a: Agent) => withHumanCheck(a.post("/api/requests")).set("Origin", ORIGIN).send(REMOTE_REQUEST);

describe("one account: a worker is a customer too", () => {
  let app: INestApplication, md: { agent: Agent; id: string }, tech: { agent: Agent; userId: string };
  before(async () => {
    app = await makeApp();
    await resetRequests(); await resetAll();
    md = await staff(app, "oa-md@example.test", ["md"]);
    tech = await approvedTechnician(app, md.agent, "oa-tech@example.test");
  });
  after(async () => { await app.close(); });

  it("a technician and an admin send a request, hold credits and follow it with their own account", async () => {
    for (const [a, id] of [[tech.agent, tech.userId], [md.agent, md.id]] as const) {
      const made = await send(a);
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { code: made.body.code } })).customerId, id);
      assert.ok(JSON.stringify((await a.get("/api/customer/requests")).body).includes(made.body.code));
      await giveLot(id, "purchase", 40, 7000);
      assert.equal((await a.get("/api/customer/credits")).body.available, 40);
      assert.ok(await prisma.customerProfile.findUnique({ where: { userId: id } }));
    }
  });

  it("someone without a confirmed number is told so", async () => {
    await createAdmin("oa-plain@example.test", "Plain", PASSWORD);
    const { agent } = await signIn(app, "oa-plain@example.test");
    const res = await send(agent);
    assert.deepEqual([res.status, res.body.message], [403, "PHONE_NEEDED"]);
  });

  it("the customer page doesn't change a worker's name; that goes through a change request", async () => {
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: tech.userId } })).name;
    const res = await tech.agent.patch("/api/customer/me").set("Origin", ORIGIN).send({ name: "نام دیگر", address: "تهران، خیابان آزمایشی" });
    assert.deepEqual([res.status, res.body.message], [403, "NAME_BY_CHANGE_REQUEST"]);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: tech.userId } })).name, before);
    assert.equal((await tech.agent.patch("/api/customer/me").set("Origin", ORIGIN).send({ address: "تهران، خیابان آزمایشی" })).status, 200);
  });

  it("a worker can't delete the account from the customer page", async () => {
    for (const [a, id] of [[tech.agent, tech.userId], [md.agent, md.id]] as const) {
      const res = await a.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true });
      assert.deepEqual([res.status, res.body.message], [409, "WORK_ACCESS"]);
      assert.ok(await prisma.user.findUnique({ where: { id } }));
    }
  });

  it("billing finds a technician's customer credits and can prepare a correction for them", async () => {
    const billing = await staff(app, "oa-bill@example.test", ["billing"]);
    const { phoneNumber } = await prisma.user.findUniqueOrThrow({ where: { id: tech.userId } });
    const found = await billing.agent.post("/api/admin/credits/search").set("Origin", ORIGIN).send({ q: phoneNumber });
    assert.deepEqual(found.body.map((u: { id: string }) => u.id), [tech.userId]);
    assert.equal((await billing.agent.get(`/api/admin/credits/${tech.userId}`)).status, 200);
    const made = await billing.agent.post("/api/admin/adjustments").set("Origin", ORIGIN).send({ userId: tech.userId, kind: "goodwill", credits: 5, reason: "تست" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
  });

  it("buying needs a mobile number first, so nobody holds credits they can't use", async () => {
    const agent = await signUpTechnician(app, "oa-nonumber@example.test");
    const buy = await agent.post("/api/customer/payments").set("Origin", ORIGIN).send({ credits: 60 });
    assert.deepEqual([buy.status, buy.body.message], [403, "PHONE_NEEDED"]);
    assert.equal(await prisma.payment.count({ where: { user: { email: "oa-nonumber@example.test" } } }), 0);
  });

  it("the 90-day clean-up of rejected applicants keeps someone who is also a customer", async () => {
    const old = new Date(Date.now() - 91 * 86_400_000), ids: string[] = [];
    for (const n of ["credit", "request", "nothing"]) {
      await signUpTechnician(app, `oa-${n}@example.test`);
      const { id } = await prisma.user.findUniqueOrThrow({ where: { email: `oa-${n}@example.test` } });
      ids.push(id);
      await prisma.technicianProfile.create({ data: { userId: id } }).catch(() => undefined);
      await prisma.technicianApplication.update({ where: { userId: id }, data: { status: "rejected", updatedAt: old } });
    }
    await giveLot(ids[0], "purchase", 30, 7000);
    await prisma.serviceRequest.create({ data: { code: "PC-OAKEEP", type: "remote", customerName: "x", customerPhone: "09121230000", category: "شبکه", description: "", customer: { connect: { id: ids[1] } } } });
    assert.equal(await eraseStaleApplicants(), 3);
    for (const id of ids) assert.equal(await prisma.technicianApplication.count({ where: { userId: id } }) + await prisma.technicianProfile.count({ where: { userId: id } }) + await prisma.declarationAcceptance.count({ where: { userId: id } }), 0);
    const left = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, role: true } });
    assert.deepEqual(new Map(left.map((u) => [u.id, u.role])), new Map([[ids[0], "customer"], [ids[1], "customer"]]));
    assert.equal(await prisma.creditLot.count({ where: { userId: ids[0] } }), 1);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { code: "PC-OAKEEP" } })).customerId, ids[1]);
    assert.deepEqual((await prisma.auditLog.findFirstOrThrow({ where: { action: "applicant.erased", target: ids[0] } })).details, { by: "retention", status: "rejected", kept: "customer" });
    assert.equal(await eraseStaleApplicants(), 0);
  });
});
