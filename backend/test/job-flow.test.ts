import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp, makeInside, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, type Customer, jobCast, post, priceId, SOFTWARE, type Tech, WINDOWS, accept, confirm, end, fullPrice, refuse } from "./job-helpers.js";
import { giveLot } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { cancelOpenRequestsOf } from "../src/retention/retention.js";
import { releaseHeldWork } from "../src/applications/transitions.js";

describe("job money flow", () => {
  let app: INestApplication;
  let t1: Tech, md2: Tech, md: { agent: import("./helpers.js").Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, t2: md2, md } = await jobCast(app, "jf"));
  });
  after(async () => { await app.close(); });

  /** A claimed request with a sent quote of `credits` (custom, so no welcome discount surprises unless asked). */
  async function quoted(opts: { credits?: number; balance?: number; type?: "remote" | "onsite" } = {}) {
    const { request, customer } = await claimedRequest(app, t1, { credits: opts.balance ?? 100, type: opts.type });
    const body = opts.type === "onsite" ? { priceItemId: await priceId(WINDOWS) } : opts.credits ? { credits: opts.credits, reason: "کار آزمایشی" } : { priceItemId: await priceId(SOFTWARE) };
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, body);
    return { request, customer, quoteId: q.body.id as string, credits: Math.ceil(q.body.credits / 2) }; // half: a first job
  }
  const cust = (c: Customer, code: string, id: string, act: string, body: Record<string, unknown> = {}) =>
    act === "accept" ? accept(c, code, id, body) : act === "decline" ? refuse(c, code, id) : confirm(c, code, id);

  it("accept holds the credits", async () => {
    const { request, customer, quoteId, credits } = await quoted();
    const r = await cust(customer, request.code, quoteId, "accept");
    assert.equal(r.status, 200);
    assert.equal((await balanceOf(customer.userId)).heldForJobs, credits);
    assert.equal((await balanceOf(customer.userId)).available, 100 - credits);
  });
  it("accept with too little credit is refused and holds nothing", async () => {
    const { request, customer, quoteId } = await quoted({ credits: 80, balance: 30 });
    const r = await cust(customer, request.code, quoteId, "accept");
    assert.deepEqual([r.status, r.body.message], [409, "NOT_ENOUGH_CREDITS"]);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status, "sent");
    assert.equal((await balanceOf(customer.userId)).available, 30);
  });
  it("two accepts at once hold once", async () => {
    const { request, customer, quoteId, credits } = await quoted();
    const res = await Promise.all([cust(customer, request.code, quoteId, "accept"), cust(customer, request.code, quoteId, "accept")]);
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 409]);
    assert.ok(res.some((r) => r.body.message === "QUOTE_CHANGED"));
    assert.equal((await balanceOf(customer.userId)).heldForJobs, credits);
  });
  it("accepting a withdrawn service is refused", async () => {
    const { request, customer, quoteId } = await quoted();
    assert.equal((await post(t1.agent, `/api/requests/${request.id}/quotes/${quoteId}/remove`)).status, 200);
    assert.equal((await cust(customer, request.code, quoteId, "accept")).body.message, "QUOTE_CHANGED");
    assert.equal((await balanceOf(customer.userId)).heldForJobs, 0);
  });
  it("decline costs nothing", async () => {
    const { request, customer, quoteId } = await quoted();
    assert.equal((await cust(customer, request.code, quoteId, "decline")).status, 200);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status, "declined");
    assert.equal((await balanceOf(customer.userId)).available, 100);
  });
  it("not done gives everything back", async () => {
    const { request, customer, quoteId } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    assert.equal((await end(t1, request.id, "not-done")).status, 200);
    assert.deepEqual(await balanceOf(customer.userId), { available: 100, cashable: 0, held: 0, heldForJobs: 0 });
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "in_progress");
  });
  it("done, then closed: the hold stays", async () => {
    const { request, customer, quoteId, credits } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    assert.equal((await end(t1, request.id)).status, 200);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "resolved");
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    assert.equal(q.status, "done");
    assert.ok(q.doneAt);
    assert.equal((await balanceOf(customer.userId)).heldForJobs, credits);
  });
  it("done ends the service only: a request that was just assigned is in progress, and closing it is a step of its own", async () => {
    const { request, customer, quoteId } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    const state = async () => [(await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, (await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status];
    assert.deepEqual(await state(), ["assigned", "accepted"]);
    assert.equal((await post(t1.agent, `/api/requests/${request.id}/quotes/${quoteId}/done`)).status, 200);
    assert.deepEqual(await state(), ["in_progress", "done"]);
    const refused = await post(t1.agent, `/api/requests/${request.id}/move`, { to: "resolved" });
    assert.deepEqual([refused.status, refused.body.message], [409, "NOTE_REQUIRED"]);
    assert.equal((await post(t1.agent, `/api/requests/${request.id}/move`, { to: "resolved", note: "انجام شد" })).status, 200);
    assert.deepEqual(await state(), ["resolved", "done"]);
    const events = await prisma.requestEvent.findMany({ where: { requestId: request.id }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(events.slice(-2).map((e) => [e.fromStatus, e.toStatus, e.note]), [["assigned", "in_progress", null], ["in_progress", "resolved", "انجام شد"]]);
  });
  it("customer confirm charges once", async () => {
    const { request, customer, quoteId, credits } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    await end(t1, request.id);
    assert.equal((await cust(customer, request.code, quoteId, "confirm")).status, 200);
    assert.equal((await cust(customer, request.code, quoteId, "confirm")).body.message, "QUOTE_CHANGED");
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    assert.deepEqual([q.status, q.chargedBy], ["charged", "customer"]);
    assert.deepEqual(await balanceOf(customer.userId), { available: 100 - credits, cashable: 0, held: 0, heldForJobs: 0 });
  });
  it("plain resolve is refused while a quote is accepted", async () => {
    const { request, customer, quoteId } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    await post(t1.agent, `/api/requests/${request.id}/move`, { to: "in_progress" });
    const r = await post(t1.agent, `/api/requests/${request.id}/move`, { to: "resolved", note: "تمام" });
    assert.deepEqual([r.status, r.body.message], [409, "QUOTE_OPEN"]);
  });
  it("cancel, release and escalate give the hold back", async () => {
    for (const how of ["cancel", "release", "escalate"]) {
      const { request, customer, quoteId } = await quoted();
      await cust(customer, request.code, quoteId, "accept");
      const r = how === "cancel" ? await post(t1.agent, `/api/requests/${request.id}/move`, { to: "cancelled", note: "لغو" })
        : how === "release" ? await post(t1.agent, `/api/requests/${request.id}/release`)
        : await post(t1.agent, `/api/requests/${request.id}/move`, { to: "escalated", note: "سخت است" });
      assert.equal(r.status, 200, how);
      assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status, "cancelled", how);
      assert.equal((await balanceOf(customer.userId)).heldForJobs, 0, how);
    }
  });
  it("another customer can't accept", async () => {
    const { request, quoteId } = await quoted();
    const other = await customerAgent(app);
    assert.equal((await cust(other, request.code, quoteId, "accept")).status, 404);
  });
  it("direct pay on site holds nothing and done records 15% owed", async () => {
    const { request, customer, quoteId } = await quoted({ type: "onsite" });
    assert.equal((await fullPrice(() => cust(customer, request.code, quoteId, "accept", { pay: "direct" }))).status, 200);
    assert.equal((await balanceOf(customer.userId)).heldForJobs, 0);
    await end(t1, request.id);
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    assert.deepEqual([q.status, q.chargedBy, q.payMethod, q.tomanValue], ["charged", "direct", "direct", 630000]);
    const debt = await prisma.techWalletEntry.findFirstOrThrow({ where: { quoteId } });
    assert.deepEqual([debt.technicianId, debt.reason, debt.change], [t1.userId, "direct_job_share", -95000]);   // 15% of 630,000, rounded to 1,000
  });
  it("an owner inside the technician's account can't finish a directly paid job", async () => {
    const { request, customer, quoteId } = await quoted({ type: "onsite" });
    await fullPrice(() => cust(customer, request.code, quoteId, "accept", { pay: "direct" }));
    await prisma.user.update({ where: { id: md.id }, data: { isOwner: true } });
    await makeInside(t1.userId, md.id);
    try {
      const r = await post(t1.agent, `/api/requests/${request.id}/quotes/${quoteId}/done`);
      assert.deepEqual([r.status, r.body.message], [403, "INSIDE_CLOSED"]);
      assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status, "accepted");
    } finally { // the technician's own sign-in again, for the tests below
      await prisma.session.updateMany({ where: { userId: t1.userId }, data: { impersonatedBy: null } });
      await prisma.user.update({ where: { id: md.id }, data: { isOwner: false } });
    }
    await end(t1, request.id);
  });
  it("direct pay with a company share of 0%: done works and nothing is owed", async () => {
    await prisma.setting.create({ data: { key: "jobs.company_share_percent", value: 0, updatedBy: "test" } });
    try {
      const { request, customer } = await claimedRequest(app, t1, { type: "onsite" });
      const q = await post(t1.agent, `/api/requests/${request.id}/quote`, { credits: 40, reason: "کار حضوری" });
      await accept(customer, request.code, q.body.id, { pay: "direct" });
      assert.equal((await end(t1, request.id)).status, 200);
      assert.equal(await prisma.techWalletEntry.count({ where: { quoteId: q.body.id } }), 0);
    } finally { await prisma.setting.deleteMany({ where: { key: "jobs.company_share_percent" } }); }
  });
  it("direct pay on a remote quote is refused", async () => {
    const { request, customer, quoteId } = await quoted();
    const r = await cust(customer, request.code, quoteId, "accept", { pay: "direct" });
    assert.deepEqual([r.status, r.body.message], [400, "DIRECT_ONSITE_ONLY"]);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status, "sent");
  });
  it("not fixed on a direct quote owes nothing", async () => {
    const { request, customer, quoteId } = await quoted({ type: "onsite" });
    await cust(customer, request.code, quoteId, "accept", { pay: "direct" });
    await end(t1, request.id, "not-done");
    assert.equal(await prisma.techWalletEntry.count({ where: { quoteId } }), 0);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status, "not_fixed");
  });
  it("a quote left unanswered is withdrawn when the request is resolved", async () => {
    const { request, customer, quoteId } = await quoted();
    await post(t1.agent, `/api/requests/${request.id}/move`, { to: "in_progress" });
    assert.equal((await post(t1.agent, `/api/requests/${request.id}/move`, { to: "resolved", note: "تلفنی حل شد" })).status, 200);
    assert.equal((await cust(customer, request.code, quoteId, "accept")).body.message, "QUOTE_CHANGED");
    assert.equal((await balanceOf(customer.userId)).heldForJobs, 0);
  });
  it("a quote can't be accepted once the request is no longer with its technician", async () => {
    const { request, customer, quoteId } = await quoted();
    await prisma.serviceRequest.update({ where: { id: request.id }, data: { assigneeId: null, status: "new" } });   // the state a release racing the accept leaves
    assert.equal((await cust(customer, request.code, quoteId, "accept")).body.message, "REQUEST_CHANGED");
    assert.equal((await balanceOf(customer.userId)).heldForJobs, 0);
  });
  it("the welcome discount is used once even when two discounted quotes are open", async () => {
    const a = await quoted();
    const b = await claimedRequest(app, md2, { customer: a.customer });
    const qb = await post(md2.agent, `/api/requests/${b.request.id}/quote`, { priceItemId: await priceId(SOFTWARE) });
    assert.equal((await cust(a.customer, a.request.code, a.quoteId, "accept")).status, 200);
    const half = await cust(a.customer, b.request.code, qb.body.id, "accept", { credits: 15 }); // the page still showed the discount
    assert.deepEqual([half.status, half.body.message], [409, "TOTAL_CHANGED:30"]);
    assert.equal((await cust(a.customer, b.request.code, qb.body.id, "accept")).status, 200);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: qb.body.id } })).credits, 30);
  });
  it("accepting a price while the technician is suspended: both go through, and no credits stay held", async () => {
    const application = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: md2.userId } });
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    for (let i = 0; i < 20; i++) {
      await prisma.technicianApplication.update({ where: { id: application.id }, data: { status: "approved" } });
      const r = await prisma.serviceRequest.create({ data: { code: `JS-${Date.now()}-${i}`, type: "remote", category: "x", description: "y", customerId: c.userId, assigneeId: md2.userId, status: "appointment_scheduled" } });
      const q = await prisma.quote.create({ data: { requestId: r.id, kind: "job", technicianId: md2.userId, customerId: c.userId, listCredits: 10, credits: 10, status: "sent" } });
      const [accept, suspend] = await Promise.all([cust(c, r.code, q.id, "accept", { credits: 5 }), post(md.agent, `/api/admin/applications/${application.id}/suspend`, { reason: "بررسی" })]);
      assert.equal(suspend.status, 200, `suspend ${i}`);
      assert.ok(accept.status === 200 || ["QUOTE_CHANGED", "REQUEST_CHANGED"].includes(accept.body.message), `accept ${i}: ${accept.status} ${accept.body.message}`);
      assert.deepEqual([(await prisma.quote.findUniqueOrThrow({ where: { id: q.id } })).status, (await balanceOf(c.userId)).available], ["cancelled", 100]);
    }
    await prisma.technicianApplication.update({ where: { id: application.id }, data: { status: "approved" } });
  });
  it("a customer's account is closed while their technician is suspended: both go through", async () => {
    for (let i = 0; i < 25; i++) {
      const c = await prisma.user.create({ data: { id: crypto.randomUUID(), name: "x", email: `close-${Date.now()}-${i}@example.test`, role: "customer" } });
      for (let k = 0; k < 6; k++) {
        const r = await prisma.serviceRequest.create({ data: { code: `JC-${Date.now()}-${i}-${k}`, type: "remote", category: "x", description: "y", customerId: c.id, assigneeId: md2.userId, status: "appointment_scheduled" } });
        await prisma.quote.create({ data: { requestId: r.id, kind: "job", technicianId: md2.userId, customerId: c.id, listCredits: 10, credits: 10, status: "sent" } });
      }
      const both = await Promise.allSettled([prisma.$transaction((tx) => cancelOpenRequestsOf(tx, c.id, "customer", new Date())),
        prisma.$transaction((tx) => releaseHeldWork(tx, md2.userId, null, "suspended"))]);
      assert.deepEqual(both.map((x) => x.status), ["fulfilled", "fulfilled"], `pair ${i}`);
      assert.equal(await prisma.quote.count({ where: { customerId: c.id, status: "sent" } }), 0);
    }
  });
  it("customer request page shows money", async () => {
    const { request, customer } = await quoted();
    const d = (await customer.agent.get(`/api/customer/requests/${request.code}`)).body;
    assert.equal(d.money.quotes.length, 1);
    assert.deepEqual([d.money.confirmHours, d.money.disputeHours], [48, 48]);
    void md;
  });
});
