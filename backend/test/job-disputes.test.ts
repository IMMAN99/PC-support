import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, type Customer, jobCast, post, priceId, type Tech, WINDOWS } from "./job-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { sweepJobs } from "../src/jobs/sweep.js";

const HOUR = 3_600_000;

describe("disputes, job records and the sweep", () => {
  let app: INestApplication;
  let t1: Tech, finance: { agent: Agent; id: string }, billing: { agent: Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, finance, billing } = await jobCast(app, "jd"));
  });
  after(async () => { await app.close(); });

  /** A done job of 20 credits paid with bought credit (or directly on site). */
  async function doneJob(opts: { direct?: boolean } = {}) {
    const { request, customer } = await claimedRequest(app, t1, { credits: 100, type: opts.direct ? "onsite" : "remote" });
    const body = opts.direct ? { priceItemId: await priceId(WINDOWS) } : { credits: 40, reason: "کار آزمایشی" };
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, body);
    if (opts.direct) await prisma.quote.update({ where: { id: q.body.id }, data: { offPercent: 0, credits: 90 } });
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${q.body.id}/accept`, opts.direct ? { pay: "direct" } : {});
    await post(t1.agent, `/api/requests/${request.id}/quote/done`, { note: "انجام شد" });
    return { request, customer, quoteId: q.body.id as string };
  }
  const dispute = (c: Customer, code: string, id: string) => post(c.agent, `/api/customer/requests/${code}/quotes/${id}/dispute`, { reason: "مشکل هنوز هست" });
  const disputeId = async (quoteId: string) => (await prisma.dispute.findUniqueOrThrow({ where: { quoteId } })).id;
  const age = (quoteId: string, hours: number) => prisma.quote.update({ where: { id: quoteId }, data: { doneAt: new Date(Date.now() - hours * HOUR) } });

  it("customer disputes a done job and auto-confirm waits", async () => {
    const { request, customer, quoteId } = await doneJob();
    assert.equal((await dispute(customer, request.code, quoteId)).status, 201);
    assert.equal((await dispute(customer, request.code, quoteId)).body.message, "DISPUTE_EXISTS");
    await age(quoteId, 49);
    await sweepJobs(new Date());
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).status, "done");
  });
  it("dispute after 48 hours is refused", async () => {
    const { request, customer, quoteId } = await doneJob();
    await age(quoteId, 49);
    assert.equal((await dispute(customer, request.code, quoteId)).body.message, "DISPUTE_CLOSED");
  });
  it("finance approves before charge: credits back", async () => {
    const { request, customer, quoteId } = await doneJob();
    await dispute(customer, request.code, quoteId);
    assert.equal((await post(finance.agent, `/api/admin/disputes/${await disputeId(quoteId)}/approve`, { note: "کار ناقص بود" })).status, 200);
    assert.deepEqual(await balanceOf(customer.userId), { available: 100, cashable: 0, held: 0, heldForJobs: 0 });
  });
  it("finance approves after charge: refund lot, cashable", async () => {
    const { request, customer, quoteId } = await doneJob();
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${quoteId}/confirm`);
    await dispute(customer, request.code, quoteId);
    await post(finance.agent, `/api/admin/disputes/${await disputeId(quoteId)}/approve`, { note: "پس می‌دهیم" });
    const b = await balanceOf(customer.userId);
    assert.deepEqual([b.available, b.cashable], [100, 20]);
    assert.ok((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).refundedAt);
  });
  it("reject charges the job", async () => {
    const { request, customer, quoteId } = await doneJob();
    await dispute(customer, request.code, quoteId);
    assert.equal((await post(finance.agent, `/api/admin/disputes/${await disputeId(quoteId)}/reject`, { note: "کار درست انجام شد" })).status, 200);
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    assert.deepEqual([q.status, q.chargedBy], ["charged", "dispute"]);
    assert.equal((await post(finance.agent, `/api/admin/disputes/${await disputeId(quoteId)}/reject`, { note: "دوباره" })).body.message, "STATUS_CHANGED");
  });
  it("billing can see disputes but not decide", async () => {
    const { request, customer, quoteId } = await doneJob();
    await dispute(customer, request.code, quoteId);
    assert.equal((await billing.agent.get("/api/admin/disputes?status=open")).status, 200);
    assert.equal((await post(billing.agent, `/api/admin/disputes/${await disputeId(quoteId)}/approve`, { note: "بله" })).status, 403);
  });
  it("the technician who did the job can't decide it even as finance", async () => {
    const { request, customer, quoteId } = await doneJob();
    await dispute(customer, request.code, quoteId);
    await prisma.quote.update({ where: { id: quoteId }, data: { technicianId: finance.id } });
    const r = await post(finance.agent, `/api/admin/disputes/${await disputeId(quoteId)}/approve`, { note: "خودم" });
    assert.deepEqual([r.status, r.body.message], [403, "POLICY_DENIED:dispute-not-own-job"]);
  });
  it("sweep charges done jobs after 48 hours once", async () => {
    const { quoteId } = await doneJob();
    await age(quoteId, 49);
    assert.ok(await sweepJobs(new Date()) >= 1);
    assert.equal(await sweepJobs(new Date()), 0);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } })).chargedBy, "auto");
  });
  it("confirm and sweep at once charge once", async () => {
    const { request, customer, quoteId } = await doneJob();
    await age(quoteId, 49);
    const [c] = await Promise.all([post(customer.agent, `/api/customer/requests/${request.code}/quotes/${quoteId}/confirm`), sweepJobs(new Date())]);
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    assert.equal(q.status, "charged");
    assert.ok(c.status === 200 ? q.chargedBy === "customer" : q.chargedBy === "auto");
  });
  it("job records list shows charged jobs with Toman value", async () => {
    const { request, customer, quoteId } = await doneJob();
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${quoteId}/confirm`);
    const rows = (await finance.agent.get(`/api/admin/jobs?technicianId=${t1.userId}`)).body as { id: string; tomanValue: number; requestCode: string }[];
    const row = rows.find((r) => r.id === quoteId)!;
    assert.deepEqual([row.tomanValue, row.requestCode], [140000, request.code]);
  });
  it("approved dispute on a direct job refunds cashable credit and the technician owes the rest", async () => {
    const { request, customer, quoteId } = await doneJob({ direct: true });
    await dispute(customer, request.code, quoteId);
    await post(finance.agent, `/api/admin/disputes/${await disputeId(quoteId)}/approve`, { note: "پول مشتری برگشت" });
    const b = await balanceOf(customer.userId);
    assert.deepEqual([b.available, b.cashable], [190, 90]);
    const owed = await prisma.techWalletEntry.aggregate({ where: { quoteId }, _sum: { change: true } });
    assert.equal(owed._sum.change, -630000);
  });

  it("a direct-paid job ended as not fixed can be disputed; approval refunds and the technician owes all of it", async () => {
    const { request, customer } = await claimedRequest(app, t1, { credits: 100, type: "onsite" });
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, { priceItemId: await priceId(WINDOWS) });
    await prisma.quote.update({ where: { id: q.body.id }, data: { offPercent: 0, credits: 90 } });
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${q.body.id}/accept`, { pay: "direct" });
    await post(t1.agent, `/api/requests/${request.id}/quote/not-fixed`, { note: "قطعه لازم است" });
    assert.equal((await dispute(customer, request.code, q.body.id)).status, 201);
    await post(finance.agent, `/api/admin/disputes/${await disputeId(q.body.id)}/approve`, { note: "مشتری پول داده بود" });
    assert.equal((await balanceOf(customer.userId)).cashable, 90);
    const owed = await prisma.techWalletEntry.aggregate({ where: { quoteId: q.body.id }, _sum: { change: true } });
    assert.equal(owed._sum.change, -630000);
  });
  it("a not-fixed job paid with credits still can't be disputed", async () => {
    const { request, customer } = await claimedRequest(app, t1, { credits: 100 });
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, { credits: 40, reason: "کار آزمایشی" });
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${q.body.id}/accept`);
    await post(t1.agent, `/api/requests/${request.id}/quote/not-fixed`, { note: "نشد" });
    assert.equal((await dispute(customer, request.code, q.body.id)).body.message, "NOT_DISPUTABLE");
  });
});

