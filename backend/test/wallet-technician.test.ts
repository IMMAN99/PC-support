import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, customerAgent, lastOutbox, makeApp, ORIGIN, prisma, resetAll, resetRequests } from "./helpers.js";
import { jobCast, post, type Tech } from "./job-helpers.js";
import { VALID_SHEBA } from "./money-helpers.js";

const DAY = 86_400_000;
const OTHER_SHEBA = "IR062960000000100324200001";

describe("technician wallet, Sheba and withdrawals", () => {
  let app: INestApplication;
  let t1: Tech, t2: Tech, md: { agent: Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, t2, md } = await jobCast(app, "wt"));
  });
  after(async () => { await app.close(); });

  const give = (technicianId: string, toman: number, availableAt = new Date(Date.now() - 1000)) =>
    prisma.techWalletEntry.create({ data: { technicianId, change: toman, reason: "job_earning", availableAt } });
  const put = (a: Agent, path: string, body: Record<string, unknown>) => a.put(path).set("Origin", ORIGIN).send(body);
  const ageSheba = (userId: string, days: number) => prisma.user.update({ where: { id: userId }, data: { payoutShebaChangedAt: new Date(Date.now() - days * DAY) } });
  const withdraw = (a: Agent, amountToman: number) => post(a, "/api/technician/wallet/withdrawals", { amountToman });

  it("wallet shows available, waiting and lines", async () => {
    await give(t1.userId, 800000);
    await give(t1.userId, 441000, new Date(Date.now() + DAY));
    const w = (await t1.agent.get("/api/technician/wallet")).body;
    assert.deepEqual([w.available, w.waiting, w.owed, w.minWithdrawalToman, w.debtLimitToman, w.sheba, w.payout], [800000, 441000, 0, 500000, 2000000, null, null]);
    assert.deepEqual([w.disputeHours, w.shebaWaitDays], [48, 7]);
    assert.deepEqual(w.lines.map((l: { change: number; waiting: boolean }) => [l.change, l.waiting]), [[441000, true], [800000, false]]);
  });
  it("bad Sheba → INVALID_SHEBA; short holder → INVALID_HOLDER", async () => {
    assert.equal((await put(t1.agent, "/api/technician/wallet/sheba", { sheba: "IR000000000000000000000000", holder: "علی رضایی" })).body.message, "INVALID_SHEBA");
    assert.equal((await put(t1.agent, "/api/technician/wallet/sheba", { sheba: VALID_SHEBA, holder: "ع" })).body.message, "INVALID_HOLDER");
  });
  it("a sign-in older than 10 minutes can't set the bank account", async () => {
    const age = (minutes: number) => prisma.session.updateMany({ where: { userId: t1.userId }, data: { createdAt: new Date(Date.now() - minutes * 60_000) } });
    await age(11);
    const r = await put(t1.agent, "/api/technician/wallet/sheba", { sheba: VALID_SHEBA, holder: "علی رضایی" });
    assert.deepEqual([r.status, r.body.message], [403, "FRESH_SIGN_IN_REQUIRED"]);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: t1.userId } })).payoutSheba, null);
    await age(0);
  });
  it("withdrawal without Sheba → NO_SHEBA", async () => {
    const r = await withdraw(t1.agent, 500000);
    assert.deepEqual([r.status, r.body.message], [409, "NO_SHEBA"]);
  });
  it("Sheba changed 6 days ago → SHEBA_TOO_NEW, 7 days → ok", async () => {
    const s = await put(t1.agent, "/api/technician/wallet/sheba", { sheba: VALID_SHEBA, holder: "علی رضایی" });
    assert.equal(s.status, 200);
    const { email } = await prisma.user.findUniqueOrThrow({ where: { id: t1.userId } });
    const mail = await lastOutbox(email, "email", /حساب بانکی/); // the owner is told, without the number
    assert.ok(mail && !mail.body.includes(VALID_SHEBA.slice(-4)));
    assert.equal((await t1.agent.get("/api/technician/wallet")).body.sheba.last4, VALID_SHEBA.slice(-4));
    await ageSheba(t1.userId, 6);
    assert.deepEqual([(await withdraw(t1.agent, 500000)).status, (await withdraw(t1.agent, 500000)).body.message], [409, "SHEBA_TOO_NEW"]);
    await ageSheba(t1.userId, 7);
  });
  it("audit has last4 only", async () => {
    const a = await prisma.auditLog.findFirstOrThrow({ where: { action: "wallet.sheba_changed", target: t1.userId } });
    assert.ok(!JSON.stringify(a.details).includes(VALID_SHEBA));
    assert.equal((a.details as { last4: string }).last4, VALID_SHEBA.slice(-4));
  });
  it("below 500,000 → BELOW_MINIMUM", async () => {
    const r = await withdraw(t1.agent, 499999);
    assert.deepEqual([r.status, r.body.message], [400, "BELOW_MINIMUM"]);
  });
  it("more than available → NOT_ENOUGH_BALANCE", async () => {
    const r = await withdraw(t1.agent, 800001);
    assert.deepEqual([r.status, r.body.message], [409, "NOT_ENOUGH_BALANCE"]);
  });
  it("two requests at once for the full amount: one wins, available ≥ 0", async () => {
    const rs = await Promise.all([withdraw(t1.agent, 800000), withdraw(t1.agent, 800000)]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
    const w = (await t1.agent.get("/api/technician/wallet")).body;
    assert.deepEqual([w.available, w.payout.amountToman, w.payout.status], [0, 800000, "requested"]);
  });
  it("second open → PAYOUT_OPEN", async () => {
    await give(t1.userId, 600000);
    const r = await withdraw(t1.agent, 500000);
    assert.deepEqual([r.status, r.body.message], [409, "PAYOUT_OPEN"]);
  });
  it("changing Sheba after a request keeps the copied Sheba on the payout", async () => {
    assert.equal((await put(t1.agent, "/api/technician/wallet/sheba", { sheba: OTHER_SHEBA, holder: "علی رضایی" })).status, 200);
    const p = await prisma.techPayout.findFirstOrThrow({ where: { technicianId: t1.userId, status: "requested" } });
    assert.equal(p.sheba, VALID_SHEBA);
  });
  it("cancel releases the hold", async () => {
    const p = await prisma.techPayout.findFirstOrThrow({ where: { technicianId: t1.userId, status: "requested" } });
    assert.equal((await post(t2.agent, `/api/technician/wallet/withdrawals/${p.id}/cancel`)).status, 404);
    assert.equal((await post(t1.agent, `/api/technician/wallet/withdrawals/${p.id}/cancel`)).status, 200);
    assert.equal((await post(t1.agent, `/api/technician/wallet/withdrawals/${p.id}/cancel`)).body.message, "STATUS_CHANGED");
    const w = (await t1.agent.get("/api/technician/wallet")).body;
    assert.deepEqual([w.available, w.payout], [1400000, null]);
  });
  it("an admin doing technician work has a wallet", async () => {
    assert.equal((await md.agent.get("/api/technician/wallet")).status, 200);
  });
  it("a customer gets 403", async () => {
    const c = await customerAgent(app);
    assert.equal((await c.agent.get("/api/technician/wallet")).status, 403);
  });
  it("a suspended or removed technician still gets out what they earned, and nothing else", async () => {
    const apply = (status: "suspended" | "revoked" | "approved" | "rejected") => prisma.technicianApplication.updateMany({ where: { userId: t2.userId }, data: { status } });
    await give(t2.userId, 1_200_000);
    await give(t2.userId, 300_000, new Date(Date.now() + DAY)); // still in the dispute time
    try {
      await apply("suspended");
      const w = (await t2.agent.get("/api/technician/wallet")).body;
      assert.deepEqual([w.available, w.waiting], [1_200_000, 300_000]);
      assert.equal((await put(t2.agent, "/api/technician/wallet/sheba", { sheba: OTHER_SHEBA, holder: "رضا احمدی" })).status, 200);
      await ageSheba(t2.userId, 7);
      assert.equal((await withdraw(t2.agent, 1_300_000)).body.message, "NOT_ENOUGH_BALANCE");
      await apply("revoked");
      assert.equal((await withdraw(t2.agent, 1_200_000)).status, 201);
      for (const path of ["/api/queue", "/api/technician/debt", "/api/technician/profile"]) assert.notEqual((await t2.agent.get(path)).status, 200, path);
      const row = ((await md.agent.get("/api/admin/payouts")).body as { technicianId: string; technicianStatus: string }[]).find((p) => p.technicianId === t2.userId);
      assert.equal(row?.technicianStatus, "revoked"); // whoever approves the money sees it
      await apply("rejected");
      assert.equal((await t2.agent.get("/api/technician/wallet")).status, 403);
    } finally { await apply("approved"); }
  });
});
