import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, type Customer, jobCast, post, priceId, type Tech, WINDOWS } from "./job-helpers.js";
import { addLot, balanceOf, holdForQuote, lockUser, refundQuote } from "../src/credits/ledger.js";
import { walletOf } from "../src/wallet/wallet.js";
import { VALID_SHEBA } from "./money-helpers.js";
import { sweepJobs } from "../src/jobs/sweep.js";

const HOUR = 3_600_000;

describe("disputes, job records and the sweep", () => {
  let app: INestApplication;
  let t1: Tech, md: { agent: Agent; id: string }, finance: { agent: Agent; id: string }, billing: { agent: Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, md, finance, billing } = await jobCast(app, "jd"));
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
  /** Finance records what the technician still owes as repaid. */
  const settle = async (technicianId: string) => {
    const owed = -(await walletOf(prisma, technicianId)).available;
    if (owed > 0) await prisma.techWalletEntry.create({ data: { technicianId, change: owed, reason: "repayment", bankRef: "REF-1" } });
  };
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
  it("the customer's history names the request of a held job and calls the money given back a refund", async () => {
    const { request, customer, quoteId } = await doneJob();
    const history = async () => ((await customer.agent.get("/api/customer/credits")).body.history as { reason: string; change: number; requestCode: string | null }[]).map((h) => [h.reason, h.change, h.requestCode]);
    assert.deepEqual(await history(), [["job_hold", -20, request.code], ["purchase", 100, null]]);
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${quoteId}/confirm`);
    await dispute(customer, request.code, quoteId);
    await post(finance.agent, `/api/admin/disputes/${await disputeId(quoteId)}/approve`, { note: "پس می‌دهیم" });
    assert.deepEqual((await history())[0], ["refund", 20, request.code]);
    // a correction made by staff is still a correction
    const a = await prisma.creditAdjustment.create({ data: { userId: customer.userId, kind: "goodwill", credits: 5, reason: "هدیه", status: "approved", preparedBy: "x" } });
    await prisma.$transaction((tx) => addLot(tx, { userId: customer.userId, source: "goodwill", credits: 5, tomanPerCredit: 0, adjustmentId: a.id, reason: "adjustment" }));
    assert.deepEqual((await history())[0], ["adjustment", 5, null]);
  });
  it("the decision goes by the price as it is at that moment, not as it was when the button was pressed", async () => {
    const { request, customer, quoteId } = await doneJob();
    await dispute(customer, request.code, quoteId);
    const id = await disputeId(quoteId);
    let answer!: ReturnType<typeof post>;
    await prisma.$transaction(async (tx) => {
      await lockUser(tx, customer.userId);
      answer = post(finance.agent, `/api/admin/disputes/${id}/approve`, { note: "پس می‌دهیم" });
      void answer.then(() => {}); // sends it now; it waits for the lock above
      await new Promise((r) => setTimeout(r, 1500));
      await tx.quote.update({ where: { id: quoteId }, data: { status: "charged", chargedAt: new Date() } });
    }, { timeout: 10_000 });
    assert.equal((await answer).status, 200);
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    assert.deepEqual([q.status, !!q.refundedAt], ["charged", true]);
    assert.equal((await balanceOf(customer.userId)).available, 100);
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
  it("one job that can't be charged doesn't stop the jobs after it", async () => {
    const stuck = await doneJob(), next = await doneJob();
    for (const j of [stuck, next]) await age(j.quoteId, 49);
    const status = async (id: string) => (await prisma.quote.findUniqueOrThrow({ where: { id } })).status;
    await prisma.$executeRawUnsafe("CREATE FUNCTION test_stuck() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''stuck''; END'");
    await prisma.$executeRawUnsafe(`CREATE TRIGGER test_stuck BEFORE UPDATE ON quote FOR EACH ROW WHEN (OLD.id = '${stuck.quoteId}') EXECUTE FUNCTION test_stuck()`);
    try { assert.equal(await sweepJobs(new Date()), 1); } finally { await prisma.$executeRawUnsafe("DROP FUNCTION test_stuck CASCADE"); }
    assert.deepEqual([await status(stuck.quoteId), await status(next.quoteId)], ["done", "charged"]);
    assert.equal(await sweepJobs(new Date()), 1); // tried again next hour
    assert.equal(await status(stuck.quoteId), "charged");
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
  it("a direct job above the refund limit: only the MD approves; the credit is cashable once the technician has covered it", async () => {
    const { request, customer, quoteId } = await doneJob({ direct: true });
    await dispute(customer, request.code, quoteId);
    const fin = await post(finance.agent, `/api/admin/disputes/${await disputeId(quoteId)}/approve`, { note: "پول مشتری برگشت" });
    assert.deepEqual([fin.status, fin.body.message], [403, "POLICY_DENIED:over-limit-needs-md"]);
    assert.equal((await post(md.agent, `/api/admin/disputes/${await disputeId(quoteId)}/approve`, { note: "پول مشتری برگشت" })).status, 200);
    const owed = await prisma.techWalletEntry.aggregate({ where: { quoteId }, _sum: { change: true } });
    assert.equal(owed._sum.change, -630000);
    const cash = async () => { const b = await balanceOf(customer.userId); return [b.available, b.cashable]; };
    assert.deepEqual(await cash(), [190, 0]);
    const ask = () => post(customer.agent, "/api/customer/cashouts", { credits: 90, sheba: VALID_SHEBA, holderName: "علی رضایی" });
    assert.equal((await ask()).body.message, "NOT_ENOUGH_CASHABLE");

    // spending it on another job and getting that job refunded doesn't make it cashable either
    const other = await prisma.quote.create({ data: { requestId: request.id, kind: "job", customerId: customer.userId, listCredits: 190, credits: 190, status: "charged", payMethod: "credits" } });
    await prisma.$transaction(async (tx) => { await holdForQuote(tx, customer.userId, 190, other.id); await refundQuote(tx, other.id, md.id); });
    assert.deepEqual(await cash(), [190, 100]); // the 100 bought ones, not the 90
    // the 90 that came back a second time still belong to the first job in the books, so they name no request
    const refunds = ((await customer.agent.get("/api/customer/credits")).body.history as { reason: string; change: number; requestCode: string | null }[]).filter((h) => h.reason === "refund");
    assert.deepEqual(refunds.map((h) => [h.change, h.requestCode]).sort(), [[100, request.code], [90, null], [90, request.code]]);

    await settle(t1.userId);
    assert.deepEqual(await cash(), [190, 190]);
    await prisma.techWalletEntry.create({ data: { technicianId: t1.userId, change: -50_000, reason: "direct_job_share" } });
    assert.deepEqual(await cash(), [190, 190]); // a later debt of the technician is not this customer's problem
    await settle(t1.userId);
  });
  it("small direct refunds of one customer add up over 30 days", async () => {
    const one = await doneJob({ direct: true });
    await prisma.quote.update({ where: { id: one.quoteId }, data: { credits: 30 } });
    await dispute(one.customer, one.request.code, one.quoteId);
    assert.equal((await post(finance.agent, `/api/admin/disputes/${await disputeId(one.quoteId)}/approve`, { note: "پس می‌دهیم" })).status, 200);
    const two = await doneJob({ direct: true });
    await prisma.quote.update({ where: { id: two.quoteId }, data: { credits: 30, customerId: one.customer.userId } });
    await prisma.serviceRequest.update({ where: { id: two.request.id }, data: { customerId: one.customer.userId } });
    await dispute(one.customer, two.request.code, two.quoteId);
    assert.equal((await post(finance.agent, `/api/admin/disputes/${await disputeId(two.quoteId)}/approve`, { note: "پس می‌دهیم" })).body.message, "POLICY_DENIED:over-limit-needs-md");
  });
  it("finance still rejects a large direct dispute, and approves a small one", async () => {
    const big = await doneJob({ direct: true });
    await dispute(big.customer, big.request.code, big.quoteId);
    assert.equal((await post(finance.agent, `/api/admin/disputes/${await disputeId(big.quoteId)}/reject`, { note: "کار درست بود" })).status, 200);
    const small = await doneJob({ direct: true });
    await prisma.quote.update({ where: { id: small.quoteId }, data: { credits: 45 } });
    await dispute(small.customer, small.request.code, small.quoteId);
    assert.equal((await post(finance.agent, `/api/admin/disputes/${await disputeId(small.quoteId)}/approve`, { note: "پس می‌دهیم" })).status, 200);
  });

  it("a direct-paid job ended as not fixed can be disputed; approval refunds and the technician owes all of it", async () => {
    const { request, customer } = await claimedRequest(app, t1, { credits: 100, type: "onsite" });
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, { priceItemId: await priceId(WINDOWS) });
    await prisma.quote.update({ where: { id: q.body.id }, data: { offPercent: 0, credits: 90 } });
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${q.body.id}/accept`, { pay: "direct" });
    await post(t1.agent, `/api/requests/${request.id}/quote/not-fixed`, { note: "قطعه لازم است" });
    assert.equal((await dispute(customer, request.code, q.body.id)).status, 201);
    await post(md.agent, `/api/admin/disputes/${await disputeId(q.body.id)}/approve`, { note: "مشتری پول داده بود" });
    await settle(t1.userId);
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

