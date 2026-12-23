import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { type Agent, customerAgent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, jobCast, post, type Tech } from "./job-helpers.js";
import { chargeQuote, chargeVisit } from "../src/jobs/jobs.js";
import { sweepJobs } from "../src/jobs/sweep.js";
import { isNight } from "../src/wallet/earnings.js";
import { addWalletLine, walletOf } from "../src/wallet/wallet.js";
import { addLot, holdForQuote, refundQuote } from "../src/credits/ledger.js";
import { walletView } from "../src/wallet/technician-wallet.controller.js";

const HOUR = 3_600_000;
/** A Tehran (UTC+03:30) wall-clock time today, as a Date. */
const tehran = (h: number, m: number) => new Date(Date.UTC(2026, 11, 19, h, m) - 210 * 60_000);

describe("technicians earn on charge", () => {
  let app: INestApplication;
  let t1: Tech, t2: Tech, md: { agent: Agent; id: string }, finance: { agent: Agent; id: string };
  let customerId: string, customer: Agent;
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, t2, md, finance } = await jobCast(app, "we"));
    ({ userId: customerId, agent: customer } = await customerAgent(app));
  });
  after(async () => { await app.close(); });

  /** A done credit job of 630,000 Toman by `technicianId`, finished at `doneAt`. */
  async function doneQuote(technicianId: string, doneAt = new Date()) {
    const r = await prisma.serviceRequest.create({ data: { code: `WE-${Math.random().toString(36).slice(2, 10)}`, type: "remote", category: "x", description: "y", customerId, assigneeId: technicianId, status: "resolved" } });
    return prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId, listCredits: 90, credits: 90, status: "done", payMethod: "credits", tomanValue: 630000, technicianId, doneAt } });
  }
  const charge = (id: string) => prisma.$transaction((tx) => chargeQuote(tx, id, "customer"));
  const earning = (quoteId: string) => prisma.techWalletEntry.findMany({ where: { quoteId, reason: "job_earning" } });

  it("customer confirm earns 70%", async () => {
    const { request, customer } = await claimedRequest(app, t1, { credits: 100 });
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, { credits: 90, reason: "کار" });
    await prisma.quote.update({ where: { id: q.body.id }, data: { offPercent: 0 } });
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${q.body.id}/accept`);
    await post(t1.agent, `/api/requests/${request.id}/quote/done`, { note: "انجام شد" });
    await prisma.quote.update({ where: { id: q.body.id }, data: { doneAt: new Date(tehran(12, 0).getTime() - 24 * HOUR) } }); // daytime: no night bonus
    assert.equal((await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${q.body.id}/confirm`)).status, 200);
    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: q.body.id } });
    const [e] = await earning(q.body.id);
    assert.deepEqual([e.technicianId, e.change], [t1.userId, Math.floor(quote.tomanValue! * 70 / 100)]);
    assert.equal(e.availableAt!.getTime(), quote.doneAt!.getTime() + 48 * HOUR);
  });
  it("70% of 630,000 is 441,000", async () => {
    const q = await doneQuote(t2.userId, tehran(12, 0));
    assert.equal(await charge(q.id), true);
    assert.deepEqual((await earning(q.id)).map((e) => e.change), [441000]);
  });
  it("senior earns 73%", async () => {
    await prisma.user.update({ where: { id: t2.userId }, data: { isSenior: true } });
    const q = await doneQuote(t2.userId, tehran(12, 0));
    await charge(q.id);
    await prisma.user.update({ where: { id: t2.userId }, data: { isSenior: false } });
    assert.deepEqual((await earning(q.id)).map((e) => e.change), [459900]);
  });
  it("night job earns 75%", async () => {
    const q = await doneQuote(t2.userId, tehran(23, 30));
    await charge(q.id);
    assert.deepEqual((await earning(q.id)).map((e) => e.change), [472500]);
  });
  it("senior at night earns 78%", async () => {
    await prisma.user.update({ where: { id: t2.userId }, data: { isSenior: true } });
    const q = await doneQuote(t2.userId, tehran(23, 30));
    await charge(q.id);
    await prisma.user.update({ where: { id: t2.userId }, data: { isSenior: false } });
    assert.deepEqual((await earning(q.id)).map((e) => e.change), [491400]);
  });
  it("the wallet tells the percent of each earning, and of nothing else", async () => {
    const t = (await prisma.user.create({ data: { id: randomUUID(), name: "ک", email: `wp-${Date.now()}@example.test`, role: "technician" } })).id;
    const toman = [630_000, 123_457, 7_001];
    for (const v of toman) { const q = await doneQuote(t, tehran(23, 30)); await prisma.quote.update({ where: { id: q.id }, data: { tomanValue: v } }); await charge(q.id); }
    await prisma.setting.upsert({ where: { key: "pay.share_percent" }, create: { key: "pay.share_percent", value: 61, updatedBy: "test" }, update: { value: 61 } });
    try { const q = await doneQuote(t, tehran(12, 0)); await prisma.quote.update({ where: { id: q.id }, data: { tomanValue: 99_999 } }); await charge(q.id); }
    finally { await prisma.setting.deleteMany({ where: { key: "pay.share_percent" } }); }
    await prisma.techWalletEntry.create({ data: { technicianId: t, change: -1000, reason: "repayment" } });
    assert.deepEqual((await walletView(t)).lines.map((l) => l.percent), [null, 61, 75, 75, 75]);
  });
  /** A daytime job of `parts` credits per lot, done by `technicianId` and charged. */
  async function paidWith(technicianId: string, parts: [source: "purchase" | "goodwill" | "refund", credits: number, giver?: string][]) {
    const c = await customerAgent(app);
    for (const [source, credits, giver] of parts) {
      const a = giver ? await prisma.creditAdjustment.create({ data: { userId: c.userId, kind: "goodwill", credits, reason: "هدیه", status: "approved", preparedBy: "x", approvedBy: giver } }) : null;
      await prisma.$transaction((tx) => addLot(tx, { userId: c.userId, source, credits, tomanPerCredit: source === "goodwill" ? 0 : 7000, adjustmentId: a?.id, reason: "adjustment" }));
    }
    const credits = parts.reduce((n, p) => n + p[1], 0);
    const q = await doneQuote(technicianId, tehran(12, 0));
    await prisma.$transaction(async (tx) => {
      const { tomanValue } = await holdForQuote(tx, c.userId, credits, q.id);
      await tx.quote.update({ where: { id: q.id }, data: { customerId: c.userId, credits, tomanValue } });
    });
    await charge(q.id);
    return { q, customerId: c.userId };
  }
  it("gift credit earns the normal share at 7,000 Toman, alone or mixed; the job's own value stays what was paid", async () => {
    const gift = await paidWith(t2.userId, [["goodwill", 30]]);
    assert.deepEqual((await earning(gift.q.id)).map((e) => e.change), [147_000]);
    const mixed = await paidWith(t2.userId, [["goodwill", 30], ["purchase", 60]]);
    assert.deepEqual((await earning(mixed.q.id)).map((e) => e.change), [441_000]);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: mixed.q.id } })).tomanValue, 420_000);
    const lines = (await walletView(t2.userId)).lines;
    assert.deepEqual([gift, mixed].map((x) => lines.find((l) => l.change === (x === gift ? 147_000 : 441_000))?.percent), [70, 70]);
  });
  it("nobody earns on gift credit they gave themselves", async () => {
    const own = await paidWith(md.id, [["goodwill", 30, md.id], ["purchase", 10]]);
    assert.deepEqual((await earning(own.q.id)).map((e) => e.change), [49_000]); // only the 10 bought credits
    const others = await paidWith(md.id, [["goodwill", 30, finance.id]]);
    assert.deepEqual((await earning(others.q.id)).map((e) => e.change), [147_000]);
  });
  it("nor when the gift comes back after a refund and pays another of their jobs, however often", async () => {
    const own = await paidWith(md.id, [["goodwill", 30, md.id]]);
    let last = own.q.id;
    for (let round = 0; round < 2; round++) {
      await prisma.$transaction((tx) => refundQuote(tx, last, null));
      const again = await doneQuote(md.id, tehran(12, 0));
      await prisma.$transaction((tx) => holdForQuote(tx, own.customerId, 30, again.id));
      await prisma.quote.update({ where: { id: again.id }, data: { customerId: own.customerId, credits: 30, tomanValue: 0 } });
      await charge(again.id);
      assert.equal((await earning(again.id)).length, 0, `round ${round}`);
      last = again.id;
    }
    await prisma.$transaction((tx) => refundQuote(tx, last, null));
    const other = await doneQuote(t2.userId, tehran(12, 0));
    await prisma.$transaction((tx) => holdForQuote(tx, own.customerId, 30, other.id));
    await prisma.quote.update({ where: { id: other.id }, data: { customerId: own.customerId, credits: 30, tomanValue: 0 } });
    await charge(other.id);
    assert.deepEqual((await earning(other.id)).map((e) => e.change), [147_000]);
  });
  it("money that was free stays free when the earning that covered it is taken back later; a disputed one never covered", async () => {
    const tech = async () => (await prisma.user.create({ data: { id: randomUUID(), name: "ک", email: `cv-${randomUUID()}@example.test`, role: "technician" } })).id;
    const c = await customerAgent(app), old = (h: number) => new Date(Date.now() - h * HOUR);
    for (const why of ["given back", "disputed"] as const) {
      const [a, b] = [await tech(), await tech()];
      const direct = await doneQuote(a);
      await prisma.quote.update({ where: { id: direct.id }, data: { status: "charged", payMethod: "direct", refundedAt: new Date() } });
      await prisma.techWalletEntry.create({ data: { technicianId: a, quoteId: direct.id, change: -140_000, reason: "dispute_refund", createdAt: old(100) } });
      await prisma.$transaction((tx) => addLot(tx, { userId: c.userId, source: "refund", credits: 20, tomanPerCredit: 7000, reason: "adjustment", quoteId: direct.id }));
      const cover = await doneQuote(a);
      await prisma.techWalletEntry.create({ data: { technicianId: a, quoteId: cover.id, change: 147_000, reason: "job_earning", createdAt: old(90), availableAt: old(42) } });
      const paid = await doneQuote(b);
      await prisma.$transaction((tx) => holdForQuote(tx, c.userId, 20, paid.id));
      await prisma.techWalletEntry.create({ data: { technicianId: b, quoteId: paid.id, change: 98_000, reason: "job_earning", createdAt: old(80), availableAt: old(32) } });
      if (why === "disputed") await prisma.dispute.create({ data: { quoteId: cover.id, reason: "خوب نبود", status: "approved" } });
      else assert.equal((await walletOf(prisma, b)).available, 98_000);
      await prisma.$transaction((tx) => addWalletLine(tx, { technicianId: a, quoteId: cover.id, change: -147_000, reason: "earning_reversal" }));
      assert.equal((await walletOf(prisma, b)).available, why === "disputed" ? 0 : 98_000, why);
    }
  });
  it("credit a technician still owes for: whoever is paid with it waits, and gets it once the debt is covered", async () => {
    const c = await customerAgent(app);
    const direct = await doneQuote(t1.userId);
    await prisma.quote.update({ where: { id: direct.id }, data: { status: "charged", payMethod: "direct", refundedAt: new Date() } });
    const before1 = (await walletOf(prisma, t1.userId)).available;
    await prisma.$transaction(async (tx) => {
      await addWalletLine(tx, { technicianId: t1.userId, quoteId: direct.id, change: -before1 - 630_000, reason: "dispute_refund" });
      await addLot(tx, { userId: c.userId, source: "refund", credits: 90, tomanPerCredit: 7000, reason: "adjustment", quoteId: direct.id });
    });
    const someone = (await prisma.user.create({ data: { id: randomUUID(), name: "ک", email: `wu-${Date.now()}@example.test`, role: "technician" } })).id;
    const job = async (credits: number, technicianId: string) => {
      const q = await doneQuote(technicianId, new Date(tehran(12, 0).getTime() - 96 * HOUR));
      await prisma.$transaction((tx) => holdForQuote(tx, c.userId, credits, q.id));
      await prisma.quote.update({ where: { id: q.id }, data: { credits, tomanValue: credits * 7000 } });
      await charge(q.id);
      return q;
    };
    await job(50, someone);
    assert.deepEqual(await walletOf(prisma, someone), { available: 0, waiting: 245_000, total: 245_000 });
    assert.deepEqual((await walletView(someone)).lines.map((l) => [l.waiting, l.waitingFor]), [[true, "repayment"]]);
    // working for that same credit doesn't cover the debt behind it
    await job(40, t1.userId);
    assert.equal((await walletOf(prisma, t1.userId)).available, -630_000);
    assert.equal((await walletOf(prisma, someone)).available, 0);
    await prisma.$transaction((tx) => addWalletLine(tx, { technicianId: t1.userId, change: 630_000, reason: "repayment", bankRef: "REF-COVER" }));
    assert.deepEqual(await walletOf(prisma, someone), { available: 245_000, waiting: 0, total: 245_000 });
    assert.equal((await walletOf(prisma, t1.userId)).available, 196_000);
  });
  it("night window crosses midnight", () => {
    assert.deepEqual([tehran(23, 30), tehran(6, 59), tehran(7, 0), tehran(21, 59), tehran(22, 0)].map((d) => isNight(d, 22, 7)), [true, true, false, false, true]);
  });
  it("confirm and sweep at once earn once", async () => {
    const q = await doneQuote(t2.userId, new Date(tehran(12, 0).getTime() - 72 * HOUR));
    await Promise.all([charge(q.id), sweepJobs(new Date()), charge(q.id)]);
    assert.equal((await earning(q.id)).length, 1);
  });
  it("visit fee earns the assigned technician", async () => {
    const r = await prisma.serviceRequest.create({ data: { code: `WV-${Math.random().toString(36).slice(2, 10)}`, type: "onsite", category: "x", description: "y", customerId, assigneeId: t2.userId, status: "assigned", appointmentAt: new Date(Date.now() - 60_000) } });
    const fee = await prisma.quote.create({ data: { requestId: r.id, kind: "visit_fee", customerId, listCredits: 50, credits: 50, status: "accepted", payMethod: "credits", tomanValue: 350000 } });
    assert.equal(await prisma.$transaction((tx) => chargeVisit(tx, r.id, "visit")), true);
    const [e] = await earning(fee.id);
    const paid = await prisma.quote.findUniqueOrThrow({ where: { id: fee.id } });
    // The visit is charged now, so between 22 and 7 in Tehran the night bonus counts: 75% instead of 70%.
    assert.deepEqual([e.technicianId, e.change], [t2.userId, isNight(paid.chargedAt!, 22, 7) ? 262500 : 245000]);
    assert.equal(paid.technicianId, t2.userId);
  });
  it("direct-paid done earns nothing and owes 95,000", async () => {
    const { request, customer } = await claimedRequest(app, t1, { credits: 100, type: "onsite" });
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, { credits: 90, reason: "کار حضوری" });
    await prisma.quote.update({ where: { id: q.body.id }, data: { offPercent: 0, credits: 90 } });
    await post(customer.agent, `/api/customer/requests/${request.code}/quotes/${q.body.id}/accept`, { pay: "direct" });
    await post(t1.agent, `/api/requests/${request.id}/quote/done`, { note: "انجام شد" });
    const lines = await prisma.techWalletEntry.findMany({ where: { quoteId: q.body.id } });
    assert.deepEqual(lines.map((l) => [l.reason, l.change]), [["direct_job_share", -95000]]);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "wallet.direct_share", target: t1.userId } }));
  });
  it("an admin doing technician work earns like a technician", async () => {
    const q = await doneQuote(md.id, tehran(12, 0));
    await charge(q.id);
    assert.deepEqual((await earning(q.id)).map((e) => [e.technicianId, e.change]), [[md.id, 441000]]);
  });
  it("open dispute keeps the earning waiting after 48 h; rejected makes it available", async () => {
    const t = (await prisma.user.create({ data: { id: randomUUID(), name: "ک", email: `wd-${Date.now()}@example.test`, role: "technician" } })).id;
    const q = await doneQuote(t, new Date(tehran(12, 0).getTime() - 72 * HOUR)); // noon: no night bonus
    await charge(q.id);
    const d = await prisma.dispute.create({ data: { quoteId: q.id, customerId, reason: "هنوز خراب است" } });
    assert.deepEqual(await walletOf(prisma, t), { available: 0, waiting: 441000, total: 441000 });
    assert.equal((await post(finance.agent, `/api/admin/disputes/${d.id}/reject`, { note: "کار انجام شده" })).status, 200);
    assert.deepEqual(await walletOf(prisma, t), { available: 441000, waiting: 0, total: 441000 });
  });
  it("approved dispute after charge reverses the earning once, never available", async () => {
    const t = (await prisma.user.create({ data: { id: randomUUID(), name: "ک", email: `wr-${Date.now()}@example.test`, role: "technician" } })).id;
    const q = await doneQuote(t, tehran(12, 0));
    await charge(q.id);
    const d = await prisma.dispute.create({ data: { quoteId: q.id, customerId, reason: "هنوز خراب است" } });
    assert.equal((await walletOf(prisma, t)).available, 0);
    assert.equal((await post(finance.agent, `/api/admin/disputes/${d.id}/approve`, { note: "پول برگشت" })).status, 200);
    assert.deepEqual(await walletOf(prisma, t), { available: 0, waiting: 0, total: 0 }); // no false debt before availableAt
    const lines = await prisma.techWalletEntry.findMany({ where: { quoteId: q.id }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(lines.map((l) => [l.reason, l.change]), [["job_earning", 441000], ["earning_reversal", -441000]]);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "wallet.reversed", target: t } }));
    assert.deepEqual(await walletOf(prisma, t, new Date(Date.now() + 100 * HOUR)), { available: 0, waiting: 0, total: 0 });
  });
  it("raising jobs.dispute_hours doesn't reopen a dispute once the earning is available", async () => {
    const q = await doneQuote(t2.userId, new Date(tehran(12, 0).getTime() - 72 * HOUR));
    await charge(q.id);
    const code = (await prisma.serviceRequest.findUniqueOrThrow({ where: { id: q.requestId } })).code;
    await prisma.setting.upsert({ where: { key: "jobs.dispute_hours" }, create: { key: "jobs.dispute_hours", value: 500, updatedBy: "test" }, update: { value: 500 } });
    try {
      const r = await post(customer, `/api/customer/requests/${code}/quotes/${q.id}/dispute`, { reason: "هنوز خراب است" });
      assert.deepEqual([r.status, r.body.message], [409, "DISPUTE_CLOSED"]);
    } finally { await prisma.setting.deleteMany({ where: { key: "jobs.dispute_hours" } }); }
  });
});
