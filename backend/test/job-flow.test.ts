import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, type Customer, jobCast, post, priceId, SOFTWARE, type Tech, WINDOWS } from "./job-helpers.js";
import { giveLot } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { cancelOpenRequestsOf } from "../src/retention/retention.js";
import { releaseHeldWork } from "../src/applications/transitions.js";

describe("job money flow", () => {
  let app: INestApplication;
  let t1: Tech, md2: Tech, md: { agent: import("./helpers.js").Agent };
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
    return { request, customer, quoteId: q.body.id as string, credits: q.body.credits as number };
  }
  const cust = (c: Customer, code: string, id: string, act: string, body: Record<string, unknown> = {}) =>
    post(c.agent, `/api/customer/requests/${code}/quotes/${id}/${act}`, body);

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
  it("accepting a replaced quote is refused", async () => {
    const { request, customer, quoteId } = await quoted();
    await post(t1.agent, `/api/requests/${request.id}/quote`, { credits: 25, reason: "قیمت تازه" });
    assert.equal((await cust(customer, request.code, quoteId, "accept")).body.message, "QUOTE_CHANGED");
    assert.equal((await balanceOf(customer.userId)).heldForJobs, 0);
  });
  it("decline costs nothing", async () => {
    const { request, customer, quoteId } = await quoted();
    assert.equal((await cust(customer, request.code, quoteId, "decline")).status, 200);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status, "declined");
    assert.equal((await balanceOf(customer.userId)).available, 100);
  });
  it("not fixed gives everything back", async () => {
    const { request, customer, quoteId } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    assert.equal((await post(t1.agent, `/api/requests/${request.id}/quote/not-fixed`, { note: "قطعه خراب است" })).status, 200);
    assert.deepEqual(await balanceOf(customer.userId), { available: 100, cashable: 0, held: 0, heldForJobs: 0 });
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "assigned");
  });
  it("done resolves the request and keeps the hold", async () => {
    const { request, customer, quoteId, credits } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    assert.equal((await post(t1.agent, `/api/requests/${request.id}/quote/done`, { note: "نرم‌افزار نصب شد" })).status, 200);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, "resolved");
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    assert.equal(q.status, "done");
    assert.ok(q.doneAt);
    assert.equal((await balanceOf(customer.userId)).heldForJobs, credits);
  });
  it("done is one step: refused, the request stays as it was; accepted, both moves are in its history", async () => {
    const { request, customer, quoteId } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    const state = async () => [(await prisma.serviceRequest.findUniqueOrThrow({ where: { id: request.id } })).status, (await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status];
    const refused = await post(t1.agent, `/api/requests/${request.id}/quote/done`);
    assert.deepEqual([refused.status, refused.body.message], [409, "NOTE_REQUIRED"]);
    assert.deepEqual(await state(), ["assigned", "accepted"]);
    assert.equal((await post(t1.agent, `/api/requests/${request.id}/quote/done`, { note: "انجام شد" })).status, 200);
    assert.deepEqual(await state(), ["resolved", "done"]);
    const events = await prisma.requestEvent.findMany({ where: { requestId: request.id }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(events.slice(-2).map((e) => [e.fromStatus, e.toStatus, e.note]), [["assigned", "in_progress", null], ["in_progress", "resolved", "انجام شد"]]);
    const audit = await prisma.auditLog.findMany({ where: { target: request.id, action: { in: ["request.in_progress", "request.resolved"] } }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(audit.map((a) => a.details), [{ from: "assigned", to: "in_progress" }, { from: "in_progress", to: "resolved" }]);
  });
  it("customer confirm charges once", async () => {
    const { request, customer, quoteId, credits } = await quoted();
    await cust(customer, request.code, quoteId, "accept");
    await post(t1.agent, `/api/requests/${request.id}/quote/done`, { note: "انجام شد" });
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
    await prisma.quote.update({ where: { id: quoteId }, data: { offPercent: 0, credits: 90 } }); // full price for round numbers
    assert.equal((await cust(customer, request.code, quoteId, "accept", { pay: "direct" })).status, 200);
    assert.equal((await balanceOf(customer.userId)).heldForJobs, 0);
    await post(t1.agent, `/api/requests/${request.id}/quote/done`, { note: "ویندوز نصب شد" });
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    assert.deepEqual([q.status, q.chargedBy, q.payMethod, q.tomanValue], ["charged", "direct", "direct", 630000]);
    const debt = await prisma.techWalletEntry.findFirstOrThrow({ where: { quoteId } });
    assert.deepEqual([debt.technicianId, debt.reason, debt.change], [t1.userId, "direct_job_share", -95000]);   // 15% of 630,000, rounded to 1,000
  });
  it("direct pay with a company share of 0%: done works and nothing is owed", async () => {
    await prisma.setting.create({ data: { key: "jobs.company_share_percent", value: 0, updatedBy: "test" } });
    try {
      const { request, customer } = await claimedRequest(app, t1, { type: "onsite" });
      const q = await post(t1.agent, `/api/requests/${request.id}/quote`, { credits: 40, reason: "کار حضوری" });
      await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${q.body.id}/accept`, { pay: "direct" });
      assert.equal((await post(t1.agent, `/api/requests/${request.id}/quote/done`, { note: "انجام شد" })).status, 200);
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
    await post(t1.agent, `/api/requests/${request.id}/quote/not-fixed`, { note: "قطعه لازم است" });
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
    assert.equal(qb.body.offPercent, 50);
    assert.equal((await cust(a.customer, a.request.code, a.quoteId, "accept")).status, 200);
    const second = await cust(a.customer, b.request.code, qb.body.id, "accept");
    assert.deepEqual([second.status, second.body.message], [409, "WELCOME_USED"]);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: qb.body.id } })).status, "cancelled");
  });
  it("accepting a price while the technician is suspended: both go through, and no credits stay held", async () => {
    const application = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: md2.userId } });
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    for (let i = 0; i < 20; i++) {
      await prisma.technicianApplication.update({ where: { id: application.id }, data: { status: "approved" } });
      const r = await prisma.serviceRequest.create({ data: { code: `JS-${Date.now()}-${i}`, type: "remote", category: "x", description: "y", customerId: c.userId, assigneeId: md2.userId, status: "appointment_scheduled" } });
      const q = await prisma.quote.create({ data: { requestId: r.id, kind: "job", technicianId: md2.userId, customerId: c.userId, listCredits: 10, credits: 10, status: "sent" } });
      const [accept, suspend] = await Promise.all([cust(c, r.code, q.id, "accept"), post(md.agent, `/api/admin/applications/${application.id}/suspend`, { reason: "بررسی" })]);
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
