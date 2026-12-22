import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp, ORIGIN, prisma } from "./helpers.js";
import { giveLot, VALID_SHEBA } from "./money-helpers.js";
import { config } from "../src/config.js";
import { eraseInactiveCustomers } from "../src/retention/retention.js";
import { balanceOf, expireDue } from "../src/credits/ledger.js";

const DAY = 86_400_000;
describe("credits: retention, expiry, account deletion", () => {
  let app: INestApplication;
  const makeInactive = (userId: string) => prisma.customerProfile.update({ where: { userId }, data: { lastActiveAt: new Date(Date.now() - (config.customerRetentionDays + 1) * DAY) } });
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  it("an inactive customer with credit is not erased; erased once the credit has expired", async () => {
    const c = await customerAgent(app);
    const lot = await giveLot(c.userId, "purchase", 60, 7000);
    await makeInactive(c.userId);
    await eraseInactiveCustomers();
    assert.ok(await prisma.user.findUnique({ where: { id: c.userId } }));
    await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expireDue(new Date());
    await eraseInactiveCustomers();
    assert.equal(await prisma.user.findUnique({ where: { id: c.userId } }), null);
    assert.equal((await prisma.creditLot.findUniqueOrThrow({ where: { id: lot.id } })).userId, null);
  });

  it("an inactive customer with an open cash-out is not erased", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "refund", 10, 7000);
    await c.agent.post("/api/customer/cashouts").set("Origin", ORIGIN).send({ credits: 10, sheba: VALID_SHEBA, holderName: "علی رضایی" });
    await makeInactive(c.userId);
    await eraseInactiveCustomers();
    assert.ok(await prisma.user.findUnique({ where: { id: c.userId } }));
  });

  it("erasure keeps money rows without personal data", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "refund", 5, 7000);
    const r = await c.agent.post("/api/customer/cashouts").set("Origin", ORIGIN).send({ credits: 5, sheba: VALID_SHEBA, holderName: "علی رضایی" });
    await prisma.cashout.update({ where: { id: r.body.id }, data: { status: "paid" } });
    await makeInactive(c.userId);
    await eraseInactiveCustomers();
    assert.equal(await prisma.user.findUnique({ where: { id: c.userId } }), null);
    const co = await prisma.cashout.findUniqueOrThrow({ where: { id: r.body.id } });
    assert.deepEqual([co.userId, co.sheba, co.holderName, co.amountToman], [null, "", "", 35_000]);
  });

  it("self-delete: refused with an open cash-out, asks about cashable and other credit, then writes it off", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "refund", 10, 7000);
    await giveLot(c.userId, "purchase", 60, 7000);
    const del = (body: Record<string, unknown> = {}) => c.agent.delete("/api/customer/me").set("Origin", ORIGIN).send(body);
    const r = await c.agent.post("/api/customer/cashouts").set("Origin", ORIGIN).send({ credits: 4, sheba: VALID_SHEBA, holderName: "علی رضایی" });
    assert.equal((await del({ forfeit: true })).body.message, "OPEN_CASHOUT");
    await c.agent.post(`/api/customer/cashouts/${r.body.id}/cancel`).set("Origin", ORIGIN).send({});
    assert.equal((await del()).body.message, "CASHABLE_CREDIT");
    assert.equal((await del({ forfeit: true })).status, 204);
    assert.equal(await prisma.user.findUnique({ where: { id: c.userId } }), null);
    const left = await prisma.ledgerEntry.findMany({ where: { reason: "expire", note: "حذف حساب", cashoutId: null, lot: { userId: null } }, take: 1 });
    assert.ok(left.length >= 1);
  });

  it("self-delete with only bought credit needs the forfeit flag", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 60, 7000);
    assert.equal((await c.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({})).body.message, "CREDIT_LEFT");
    assert.equal((await c.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true })).status, 204);
  });

  it("self-delete with a payment in flight is refused", async () => {
    const c = await customerAgent(app);
    await prisma.payment.create({ data: { userId: c.userId, credits: 60, amountToman: 420000, offPercent: 0, gateway: "fake", authority: `F-del-${c.userId}`, status: "pending" } });
    assert.equal((await c.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true })).body.message, "PAYMENT_PENDING");
  });

  async function doneJob(userId: string) {
    const r = await prisma.serviceRequest.create({ data: { code: `JR-${userId.slice(0, 8)}`, type: "remote", category: "x", description: "y", customerId: userId, status: "resolved" } });
    return prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId: userId, listCredits: 20, credits: 20, status: "done", payMethod: "credits", doneAt: new Date() } });
  }
  it("self-delete waits for a job's money to settle", async () => {
    const c = await customerAgent(app);
    await doneJob(c.userId);
    assert.equal((await c.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true })).body.message, "JOB_MONEY_OPEN");
  });
  it("inactive-customer erasure skips a customer with a done job", async () => {
    const c = await customerAgent(app);
    await doneJob(c.userId);
    await makeInactive(c.userId);
    await eraseInactiveCustomers();
    assert.ok(await prisma.user.findUnique({ where: { id: c.userId } }));
  });

  it("self-delete with no credit works as before", async () => {
    const c = await customerAgent(app);
    assert.equal((await c.agent.delete("/api/customer/me").set("Origin", ORIGIN)).status, 204);
    assert.equal((await balanceOf(c.userId)).available, 0);
  });
});
