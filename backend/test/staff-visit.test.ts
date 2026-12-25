import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, customerAgent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { type Customer, claimedRequest, jobCast, post, type Tech } from "./job-helpers.js";
import { giveLot, staff } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { holdVisitFee } from "../src/jobs/jobs.js";
import { moveApplication } from "../src/applications/transitions.js";

const DAY = 86_400_000;
let slot = 0;
/** A time no other visit in this file is near. */
const at = () => new Date(Date.now() + 2 * DAY + ++slot * 3 * 3_600_000).toISOString();

describe("staff set a home visit: the customer is told, the cost is held", () => {
  let app: INestApplication, t1: Tech, t2: Tech, md: { agent: Agent; id: string }, lead: { agent: Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll(); await resetRequests();
    ({ t1, t2, md } = await jobCast(app, "sv"));
    lead = await staff(app, "sv-lead@example.test", ["city_lead"]);
  });
  after(async () => { await prisma.setting.deleteMany({ where: { key: "jobs.visit_fee_credits" } }); await app.close(); });

  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const working = async (credits: number, customer?: Customer) => {
    const x = await claimedRequest(app, t1, { credits, customer });
    assert.equal((await post(t1.agent, `/api/requests/${x.request.id}/move`, { to: "in_progress" })).status, 200);
    return x;
  };
  const visit = (id: string, extra: object = {}) => post(t1.agent, `/api/requests/${id}/move`, { to: "appointment_scheduled", appointmentKind: "onsite", appointmentAt: at(), ...extra });
  const fees = (requestId: string) => prisma.quote.findMany({ where: { requestId, kind: "visit_fee" }, orderBy: { createdAt: "asc" } });
  const fresh = (id: string) => prisma.serviceRequest.findUniqueOrThrow({ where: { id } });

  it("without the tick, or with another amount than today's, nothing is saved", async () => {
    const { request: r, customer: c } = await working(80);
    for (const x of [{}, { visitCostTold: 40 }, { visitCostTold: true }, { visitCostTold: "50" }]) assert.deepEqual(said(await visit(r.id, x)), [409, "COST_NOT_TOLD"]);
    assert.deepEqual([(await fresh(r.id)).status, (await balanceOf(c.userId)).available, (await fees(r.id)).length], ["in_progress", 80, 0]);
  });

  it("with the tick: 50 credits held, who told the customer is recorded, one SMS, and the customer sees it", async () => {
    const { request: r, customer: c } = await working(80);
    assert.equal((await visit(r.id, { visitCostTold: 50 })).status, 200);
    const b = await balanceOf(c.userId);
    assert.deepEqual([b.available, b.heldForJobs], [30, 50]);
    assert.deepEqual((await fees(r.id)).map((f) => [f.status, f.credits, f.payMethod]), [["accepted", 50, "credits"]]);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "request.visit_cost_told", target: r.id } });
    assert.deepEqual([log.actorId, log.details], [t1.userId, { credits: 50 }]);
    const sms = await prisma.devOutbox.findMany({ where: { recipient: (await fresh(r.id)).customerPhone!, subject: "Home visit booked" } });
    assert.deepEqual(sms.map((m) => m.body), ["۵۰"]);
    const seen = await c.agent.get(`/api/customer/requests/${r.code}`);
    assert.ok(JSON.stringify(seen.body).includes("visit_fee"));
    // the existing rules take over: due only after the time, then charged once
    assert.deepEqual(said(await post(t1.agent, `/api/requests/${r.id}/visit/happened`)), [409, "VISIT_NOT_DUE"]);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { appointmentAt: new Date(Date.now() - 60_000) } });
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/visit/happened`)).status, 200);
    assert.equal((await fees(r.id))[0].status, "charged");
  });

  it("too few credits: says how many are missing, and saves nothing", async () => {
    const { request: r, customer: c } = await working(20);
    assert.deepEqual(said(await visit(r.id, { visitCostTold: 50 })), [409, "CUSTOMER_SHORT:30"]);
    assert.deepEqual([(await fresh(r.id)).status, (await balanceOf(c.userId)).available, (await fees(r.id)).length], ["in_progress", 20, 0]);
  });

  it("cancel gives the credits back", async () => {
    const { request: r, customer: c } = await working(80);
    assert.equal((await visit(r.id, { visitCostTold: 50 })).status, 200);
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "مشتری نخواست" })).status, 200);
    assert.equal((await balanceOf(c.userId)).available, 80);
  });

  it("two saves at the same moment hold the cost once", async () => {
    const { request: r, customer: c } = await working(200);
    const both = await Promise.all([visit(r.id, { visitCostTold: 50 }), visit(r.id, { visitCostTold: 50 })]);
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
    assert.deepEqual([(await fees(r.id)).length, (await balanceOf(c.userId)).available], [1, 150]);
  });

  it("a visit the customer booked and paid for: no tick, nothing more; another time or technician: nothing more", async () => {
    const c = await customerAgent(app);
    const { request: r } = await working(80, c);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { type: "onsite", visitChoice: "visit" } });
    await prisma.quote.create({ data: { requestId: r.id, kind: "visit_fee", customerId: c.userId, listCredits: 50, credits: 50, status: "charged", payMethod: "credits" } });
    assert.deepEqual((await lead.agent.get(`/api/admin/onsite/${r.id}/visit-fee`)).body, { credits: 0 });
    for (let i = 0; i < 2; i++) assert.equal((await post(lead.agent, `/api/admin/onsite/${r.id}/schedule`, { at: at() })).status, 200);
    assert.equal((await post(lead.agent, `/api/admin/onsite/${r.id}/swap`, { technicianId: t2.userId })).status, 200);
    assert.deepEqual([(await fees(r.id)).length, (await balanceOf(c.userId)).available], [1, 80]);
  });

  it("a refunded visit cost doesn't pay for the next visit", async () => {
    const { request: r, customer: c } = await working(80);
    await prisma.quote.create({ data: { requestId: r.id, kind: "visit_fee", customerId: c.userId, listCredits: 50, credits: 50, status: "charged", payMethod: "credits", refundedAt: new Date() } });
    assert.deepEqual(said(await visit(r.id)), [409, "COST_NOT_TOLD"]);
  });

  it("the city lead sets the time of a home visit that holds nothing: same rules", async () => {
    const { request: r, customer: c } = await working(80);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { type: "onsite", visitChoice: "visit" } });
    assert.deepEqual((await lead.agent.get(`/api/admin/onsite/${r.id}/visit-fee`)).body, { credits: 50, missing: 0, available: 80 });
    assert.deepEqual(said(await post(lead.agent, `/api/admin/onsite/${r.id}/schedule`, { at: at() })), [409, "COST_NOT_TOLD"]);
    assert.equal((await post(lead.agent, `/api/admin/onsite/${r.id}/schedule`, { at: at(), visitCostTold: 50 })).status, 200);
    assert.equal((await balanceOf(c.userId)).available, 30);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "in_progress", visitChoice: "office" } });
    assert.deepEqual((await lead.agent.get(`/api/admin/onsite/${r.id}/visit-fee`)).body, { credits: 0 }, "an office visit costs nothing");
  });

  it("the technician hears enough or how many are missing, not the balance; only the request's own technician asks", async () => {
    const { request: r, customer: c } = await working(20);
    const ask = (a: Agent) => a.get(`/api/requests/${r.id}/visit-fee`);
    assert.deepEqual((await ask(t1.agent)).body, { credits: 50, missing: 30 });
    await giveLot(c.userId, "purchase", 100, 7000);
    assert.deepEqual((await ask(t1.agent)).body, { credits: 50, missing: 0 });
    assert.deepEqual((await ask(md.agent)).body, { credits: 50, missing: 0, available: 120 });
    assert.equal((await ask(t2.agent)).status, 403);
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "تست" })).status, 200);
    assert.deepEqual((await ask(t1.agent)).body, { credits: 0 }, "the job is over: nothing about the customer's credits");
  });

  it("a visit the customer booked gets an office time instead: the held cost goes back", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 80, 7000);
    const { request: r } = await claimedRequest(app, t1, { type: "onsite", customer: c });
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { visitChoice: "visit" } });
    await prisma.$transaction((tx) => holdVisitFee(tx, r.id, c.userId, 50));
    assert.equal((await balanceOf(c.userId)).available, 30);
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/move`, { to: "in_progress" })).status, 200);
    const day = new Date(Date.now() + 30 * DAY); day.setUTCHours(7, 30, 0, 0);
    assert.equal((await visit(r.id, { appointmentKind: "office", appointmentAt: day.toISOString() })).status, 200);
    assert.deepEqual([(await fees(r.id)).map((f) => f.status), (await balanceOf(c.userId)).available], [["cancelled"], 80]);
  });

  it("back to the queue because the technician left: a visit the customer never booked gives the cost back", async () => {
    const { request: r, customer: c } = await working(80);
    assert.equal((await visit(r.id, { visitCostTold: 50 })).status, 200);
    const application = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: t1.userId } });
    await moveApplication(application.id, "suspended", { kind: "admin", id: md.id }, { reason: "تست" });
    try {
      assert.deepEqual([(await fresh(r.id)).status, (await fees(r.id)).map((f) => f.status), (await balanceOf(c.userId)).available], ["new", ["cancelled"], 80]);
    } finally { await prisma.technicianApplication.update({ where: { id: application.id }, data: { status: "approved" } }); }
  });

  it("no customer account: only an office time; a cost of 0: as before, without a tick", async () => {
    const make = () => prisma.serviceRequest.create({ data: { code: `SV-${Date.now()}`, type: "onsite", category: "x", description: "x", visitChoice: "visit", status: "assigned", assigneeId: t2.userId } });
    const r = await make();
    assert.deepEqual((await lead.agent.get(`/api/admin/onsite/${r.id}/visit-fee`)).body, { credits: 50, noAccount: true });
    assert.deepEqual(said(await post(lead.agent, `/api/admin/onsite/${r.id}/schedule`, { at: at(), visitCostTold: 50 })), [409, "NO_CUSTOMER_ACCOUNT"]);
    await prisma.setting.create({ data: { key: "jobs.visit_fee_credits", value: 0, updatedBy: "test" } });
    assert.deepEqual((await lead.agent.get(`/api/admin/onsite/${r.id}/visit-fee`)).body, { credits: 0 });
    assert.equal((await post(lead.agent, `/api/admin/onsite/${r.id}/schedule`, { at: at() })).status, 200);
    assert.equal((await fees(r.id)).length, 0);
    await prisma.setting.deleteMany({ where: { key: "jobs.visit_fee_credits" } });
  });
});
