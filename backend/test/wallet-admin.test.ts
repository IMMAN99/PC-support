import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { jobCast, post, type Tech } from "./job-helpers.js";
import { staff, VALID_SHEBA } from "./money-helpers.js";
import { walletOf } from "../src/wallet/wallet.js";

describe("staff wallets and payout steps", () => {
  let app: INestApplication;
  let t1: Tech, t2: Tech, md: { agent: Agent; id: string }, finance: { agent: Agent; id: string }, billing: { agent: Agent; id: string }, support: { agent: Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, t2, md, finance, billing } = await jobCast(app, "wa"));
    support = await staff(app, "wa-sup@example.test", ["support"]);
    for (const t of [t1, t2]) await prisma.user.update({ where: { id: t.userId }, data: { payoutSheba: VALID_SHEBA, payoutShebaHolder: "علی رضایی", payoutShebaChangedAt: new Date(Date.now() - 30 * 86_400_000) } });
    await prisma.techWalletEntry.create({ data: { technicianId: t2.userId, change: -300000, reason: "direct_job_share" } });
  });
  after(async () => { await app.close(); });

  /** A requested payout of `toman` for t1, after giving that much available money. */
  async function requested(toman: number) {
    await prisma.techWalletEntry.create({ data: { technicianId: t1.userId, change: toman, reason: "job_earning", availableAt: new Date(Date.now() - 1000) } });
    const r = await post(t1.agent, "/api/technician/wallet/withdrawals", { amountToman: toman });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as string;
  }
  const step = (a: Agent, id: string, s: string, body: Record<string, unknown> = {}) => post(a, `/api/admin/payouts/${id}/${s}`, body);

  it("full flow request → prepare → approve → paid", async () => {
    const id = await requested(600000);
    assert.equal((await step(billing.agent, id, "prepare")).status, 200);
    assert.equal((await step(finance.agent, id, "approve")).status, 200);
    assert.equal((await step(billing.agent, id, "paid", { bankRef: "B" })).body.message, "BANK_REF_REQUIRED");
    assert.equal((await step(billing.agent, id, "paid", { bankRef: "BANK-1234" })).status, 200);
    const p = await prisma.techPayout.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([p.status, p.bankRef, p.preparedBy, p.approvedBy, p.paidBy], ["paid", "BANK-1234", billing.id, finance.id, billing.id]);
    assert.equal((await walletOf(prisma, t1.userId)).available, 0);
    const audits = await prisma.auditLog.findMany({ where: { target: id, action: { startsWith: "payout." } } });
    assert.deepEqual(audits.map((a) => a.action).sort(), ["payout.approved", "payout.paid", "payout.prepared", "payout.requested"]);
    assert.ok(audits.every((a) => !JSON.stringify(a.details).includes(VALID_SHEBA)));
  });
  it("reject at prepared releases the hold", async () => {
    const id = await requested(500000);
    await step(billing.agent, id, "prepare");
    assert.equal((await step(billing.agent, id, "reject", {})).body.message, "REASON_REQUIRED");
    assert.equal((await step(billing.agent, id, "reject", { reason: "شبا اشتباه است" })).status, 200);
    assert.equal((await walletOf(prisma, t1.userId)).available, 500000);
    assert.equal((await prisma.techPayout.findUniqueOrThrow({ where: { id } })).status, "rejected");
  });
  it("preparer can't approve; approver can't mark paid", async () => {
    await prisma.techWalletEntry.create({ data: { technicianId: t1.userId, change: -500000, reason: "repayment" } }); // spend the released money
    const id = await requested(500000);
    await step(md.agent, id, "prepare");
    const a = await step(md.agent, id, "approve");
    assert.deepEqual([a.status, a.body.message], [403, "POLICY_DENIED:money-prepare-approve"]);
    assert.equal((await step(finance.agent, id, "approve")).status, 200);
    await prisma.techPayout.update({ where: { id }, data: { approvedBy: md.id } });
    const p = await step(md.agent, id, "paid", { bankRef: "BANK-9" });
    assert.deepEqual([p.status, p.body.message], [403, "POLICY_DENIED:money-prepare-approve"]);
    assert.equal((await step(billing.agent, id, "paid", { bankRef: "BANK-9" })).status, 200);
  });
  it("over 20,000,000 needs md; double approve: one wins", async () => {
    const id = await requested(20_000_001);
    await step(billing.agent, id, "prepare");
    const f = await step(finance.agent, id, "approve");
    assert.deepEqual([f.status, f.body.message], [403, "POLICY_DENIED:over-limit-needs-md"]);
    const both = await Promise.all([step(md.agent, id, "approve"), step(md.agent, id, "approve")]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await step(finance.agent, id, "reject", { reason: "بررسی دوباره" })).status, 200);
  });
  it("nobody acts on their own payout", async () => {
    await prisma.user.update({ where: { id: md.id }, data: { payoutSheba: VALID_SHEBA, payoutShebaHolder: "مدیر", payoutShebaChangedAt: new Date(Date.now() - 30 * 86_400_000) } });
    await prisma.techWalletEntry.create({ data: { technicianId: md.id, change: 500000, reason: "job_earning", availableAt: new Date(Date.now() - 1000) } });
    const r = await post(md.agent, "/api/technician/wallet/withdrawals", { amountToman: 500000 });
    assert.equal(r.status, 201);
    const own = await step(md.agent, r.body.id, "prepare");
    assert.deepEqual([own.status, own.body.message], [403, "POLICY_DENIED:payout-not-own"]);
    await step(billing.agent, r.body.id, "prepare");
    assert.equal((await step(md.agent, r.body.id, "approve")).body.message, "POLICY_DENIED:payout-not-own");
    assert.equal((await step(finance.agent, r.body.id, "reject", { reason: "آزمایشی" })).status, 200);
  });
  it("billing sees full Sheba on payouts; support lists wallets without Sheba and can't see payouts", async () => {
    type Row = { technicianId: string; sheba: string; shebaHolder: string; status: string };
    const mine = (rows: Row[]) => rows.filter((r) => r.technicianId === t1.userId); // other suites leave payouts behind
    const rows = mine((await billing.agent.get("/api/admin/payouts")).body);
    assert.equal(rows.length, 4); // md's own payout belongs to md, not t1
    assert.deepEqual([rows[0].sheba, rows[0].shebaHolder], [VALID_SHEBA, "علی رضایی"]);
    assert.deepEqual(mine((await billing.agent.get("/api/admin/payouts?status=paid")).body).map((r) => r.status), ["paid", "paid"]);
    assert.equal((await support.agent.get("/api/admin/payouts")).status, 403);
    const w = await support.agent.get("/api/admin/wallets");
    assert.equal(w.status, 200);
    assert.ok(!JSON.stringify(w.body).includes(VALID_SHEBA));
    const ids = (w.body as { technicianId: string }[]).map((x) => x.technicianId);
    assert.ok(ids.indexOf(t2.userId) < ids.indexOf(t1.userId), "owed first");
    const t2row = w.body.find((x: { technicianId: string }) => x.technicianId === t2.userId);
    assert.deepEqual(t2row, { technicianId: t2.userId, name: t2row.name, available: -300000, waiting: 0, owed: 300000, former: false });
    const one = await support.agent.get(`/api/admin/wallets/${t1.userId}`);
    assert.equal(one.status, 200);
    assert.ok(Array.isArray(one.body.lines) && !JSON.stringify(one.body).includes(VALID_SHEBA));
  });
  it("job records show the earning", async () => {
    const r = await prisma.serviceRequest.create({ data: { code: `WA-${Date.now()}`, type: "remote", category: "x", description: "y", assigneeId: t2.userId, status: "resolved" } });
    const q = await prisma.quote.create({ data: { requestId: r.id, kind: "job", listCredits: 90, credits: 90, status: "charged", payMethod: "credits", tomanValue: 630000, technicianId: t2.userId, chargedAt: new Date() } });
    await prisma.techWalletEntry.create({ data: { technicianId: t2.userId, change: 441000, reason: "job_earning", quoteId: q.id, availableAt: new Date() } });
    const rows = (await finance.agent.get("/api/admin/jobs")).body as { id: string; earningToman: number | null }[];
    assert.equal(rows.find((x) => x.id === q.id)?.earningToman, 441000);
  });
});
