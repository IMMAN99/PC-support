import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { type Agent, customerAgent, makeApp, ORIGIN, prisma, resetAll, resetRequests, withHumanCheck } from "./helpers.js";
import { giveLot } from "./money-helpers.js";
import { startPlanMonth } from "../src/plans/plans.js";

const VISIT = { type: "onsite", name: "مشتری حضوری", category: "نصب ویندوز", description: "نصب ویندوز", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" };
const ask = async (agent: Agent) => { const r = await agent.get("/api/customer/credit-check"); assert.equal(r.status, 200); return r.body; };

describe("what a customer can spend now", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); await resetAll(); await resetRequests(); });
  after(async () => { await app.close(); });

  it("a new customer has nothing", async () => {
    const c = await customerAgent(app);
    assert.deepEqual(await ask(c.agent), { available: 0, freeUrgent: false, paying: false });
  });
  it("counts bought credit, without what a booked home visit holds, and never someone else's", async () => {
    const c = await customerAgent(app), other = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000); await giveLot(other.userId, "purchase", 900, 7000);
    assert.equal((await ask(c.agent)).available, 100);
    assert.equal((await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send(VISIT)).status, 201);
    assert.equal((await ask(c.agent)).available, 50);
  });
  it("expired credit doesn't count", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    await prisma.creditLot.updateMany({ where: { userId: c.userId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await ask(c.agent)).available, 0);
  });
  it("a subscriber's urgent request is free until the month's uses are spent", async () => {
    const c = await customerAgent(app);
    await prisma.$transaction((tx) => startPlanMonth(tx, { userId: c.userId, plan: "home", paymentId: randomUUID(), amountToman: 1_995_000 }));
    assert.equal((await ask(c.agent)).freeUrgent, true);
    await prisma.subscription.updateMany({ where: { userId: c.userId }, data: { priorityUsed: 4 } });
    assert.equal((await ask(c.agent)).freeUrgent, false);
  });
  it("says when a payment is still being checked, so nobody pays twice", async () => {
    const c = await customerAgent(app);
    const p = await prisma.payment.create({ data: { userId: c.userId, credits: 60, amountToman: 420_000, offPercent: 0, gateway: "fake", status: "pending", authority: randomUUID() } });
    assert.equal((await ask(c.agent)).paying, true);
    await prisma.payment.update({ where: { id: p.id }, data: { status: "failed" } });
    assert.equal((await ask(c.agent)).paying, false);
  });
});
