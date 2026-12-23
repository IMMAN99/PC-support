import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { jobCast, post, type Tech } from "./job-helpers.js";

/** Wallet lines are never deleted, so every run needs its own bank references. */
const RUN = Date.now();

describe("what technicians owe", () => {
  let app: INestApplication;
  let t1: Tech, t2: Tech, finance: { agent: Agent; id: string }, billing: { agent: Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, t2, finance, billing } = await jobCast(app, "jdb"));
    await prisma.techWalletEntry.create({ data: { technicianId: t1.userId, change: -94500, reason: "direct_job_share" } });
  });
  after(async () => { await app.close(); });

  it("technician sees what they owe", async () => {
    const r = await t1.agent.get("/api/technician/debt");
    assert.equal(r.status, 200);
    assert.equal(r.body.balanceToman, 94500);
    assert.deepEqual(r.body.lines.map((l: { reason: string; change: number }) => [l.reason, l.change]), [["direct_job_share", 94500]]);
  });
  it("debt lines leave out earnings and withdrawals", async () => {
    await prisma.techWalletEntry.create({ data: { technicianId: t1.userId, change: 10000, reason: "job_earning", availableAt: new Date(Date.now() + 3_600_000) } });
    const r = await t1.agent.get("/api/technician/debt");
    assert.deepEqual(r.body.lines.map((l: { reason: string }) => l.reason), ["direct_job_share"]);
    const a = await finance.agent.get(`/api/admin/debts/${t1.userId}`);
    assert.deepEqual(a.body.lines.map((l: { reason: string }) => l.reason), ["direct_job_share"]);
  });
  it("a technician can't see another's debt", async () => {
    assert.equal((await t2.agent.get("/api/technician/debt")).body.balanceToman, 0);
    assert.equal((await t2.agent.get(`/api/admin/debts/${t1.userId}`)).status, 403);
  });
  it("nobody records a repayment of their own debt", async () => {
    await prisma.techWalletEntry.create({ data: { technicianId: finance.id, change: -50000, reason: "direct_job_share" } });
    const r = await post(finance.agent, `/api/admin/debts/${finance.id}/repayment`, { amountToman: 50000, bankRef: "REF-0001" });
    assert.deepEqual([r.status, r.body.message], [403, "POLICY_DENIED:payout-not-own"]);
    assert.equal(await prisma.techWalletEntry.count({ where: { technicianId: finance.id, reason: "repayment" } }), 0);
  });
  it("finance records a repayment with a bank reference", async () => {
    const bad = await post(finance.agent, `/api/admin/debts/${t1.userId}/repayment`, { amountToman: 40000 });
    assert.equal(bad.status, 400);
    const r = await post(finance.agent, `/api/admin/debts/${t1.userId}/repayment`, { amountToman: 40000, bankRef: `REF-${RUN}` });
    assert.equal(r.status, 201);
    assert.equal((await t1.agent.get("/api/technician/debt")).body.balanceToman, 54500);
    const list = (await finance.agent.get("/api/admin/debts")).body as { technicianId: string; balanceToman: number }[];
    assert.equal(list.find((x) => x.technicianId === t1.userId)?.balanceToman, 54500);
    assert.equal(await prisma.auditLog.count({ where: { action: "debt.repayment", target: t1.userId } }), 1);
  });
  it("repayment above the balance is refused", async () => {
    const r = await post(finance.agent, `/api/admin/debts/${t1.userId}/repayment`, { amountToman: 999000, bankRef: `REF-${RUN}-1` });
    assert.deepEqual([r.status, r.body.message], [409, "MORE_THAN_OWED"]);
  });
  it("billing sees balances but can't record", async () => {
    assert.equal((await billing.agent.get("/api/admin/debts")).status, 200);
    assert.equal((await billing.agent.get(`/api/admin/debts/${t1.userId}`)).status, 200);
    assert.equal((await post(billing.agent, `/api/admin/debts/${t1.userId}/repayment`, { amountToman: 1000, bankRef: "REF-2" })).status, 403);
  });
  it("one bank transfer is recorded once, for whoever, however its reference is typed", async () => {
    const pay = (id: string, bankRef: string) => post(finance.agent, `/api/admin/debts/${id}/repayment`, { amountToman: 1000, bankRef });
    await prisma.techWalletEntry.create({ data: { technicianId: t2.userId, change: -9000, reason: "direct_job_share" } });
    assert.equal((await pay(t1.userId, `TR-${RUN}-4471`)).status, 201);
    for (const [id, ref] of [[t1.userId, `TR-${RUN}-4471`], [t1.userId, ` tr-${RUN}-۴۴۷۱ `], [t2.userId, `TR-${RUN}-4471`]] as const) {
      const r = await pay(id, ref);
      assert.deepEqual([r.status, r.body.message], [409, "BANK_REF_USED"], ref);
    }
    const both = await Promise.all([pay(t1.userId, `TR-${RUN}-5000`), pay(t2.userId, `TR-${RUN}-5000`)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    assert.equal((await pay(t1.userId, `TR-${RUN}-5001`)).status, 201);
  });
  it("a last bit under 1,000 Toman can be paid off exactly", async () => {
    const pay = (amountToman: number, ref: string) => post(finance.agent, `/api/admin/debts/${t2.userId}/repayment`, { amountToman, bankRef: `SM-${RUN}-${ref}` });
    const now = async () => (await prisma.techWalletEntry.aggregate({ where: { technicianId: t2.userId }, _sum: { change: true } }))._sum.change ?? 0;
    await prisma.techWalletEntry.create({ data: { technicianId: t2.userId, change: -700 - await now(), reason: "direct_job_share" } });
    assert.deepEqual([(await pay(699, "A")).status, (await pay(701, "B")).status, (await pay(0, "C")).status], [400, 409, 400]);
    assert.equal((await pay(700, "D")).status, 201);
    assert.equal(await now(), 0);
  });
});
