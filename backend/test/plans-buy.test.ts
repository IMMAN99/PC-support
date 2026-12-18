import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { customerAgent, type Agent, makeApp, ORIGIN, prisma } from "./helpers.js";
import { fakeGateway, useGateway, type FakeGateway } from "../src/payments/gateway.js";
import { settlePayment, sweepPending } from "../src/payments/settle.js";
import { holdForQuote } from "../src/credits/ledger.js";
import { giveLot } from "./money-helpers.js";

const DAY = 86_400_000;

describe("buying a plan", () => {
  let app: INestApplication;
  let c: { agent: Agent; userId: string; phone: string };
  let g: FakeGateway;
  const buy = (body: object) => c.agent.post("/api/customer/payments").set("Origin", ORIGIN).send(body);
  const buyPlan = async (plan: "home" | "office") => { const r = await buy({ plan }); assert.equal(r.status, 201, JSON.stringify(r.body)); g.pay(String(r.body.redirectUrl).split("/").pop()!); return r.body.paymentId as string; };
  const months = () => prisma.subscription.findMany({ where: { userId: c.userId }, orderBy: { startsAt: "asc" } });
  /** Moves every month of this customer back in time, as if `days` had passed. */
  const age = async (days: number) => {
    for (const m of await months()) await prisma.subscription.update({ where: { id: m.id }, data: { startsAt: new Date(m.startsAt.getTime() - days * DAY), endsAt: new Date(m.endsAt.getTime() - days * DAY) } });
  };

  before(async () => { app = await makeApp(); });
  beforeEach(async () => { g = fakeGateway("http://api"); useGateway(g); c = await customerAgent(app); });
  after(async () => { useGateway(null); await app.close(); });

  it("plan payment settles into one lot and one month", async () => {
    const id = await buyPlan("home");
    const p = await prisma.payment.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([p.plan, p.credits, p.amountToman], ["home", 300, 1_995_000]);
    assert.equal(await settlePayment(id), "paid");
    const [m] = await months();
    const lot = await prisma.creditLot.findUniqueOrThrow({ where: { id: m.lotId } });
    assert.deepEqual([lot.source, lot.credits, lot.tomanPerCredit, m.plan, m.paymentId], ["plan", 300, 6650, "home", id]);
    assert.equal(m.endsAt.getTime() - m.startsAt.getTime(), 30 * DAY);
    assert.equal(lot.expiresAt.getTime() - m.startsAt.getTime(), 60 * DAY);
  });
  it("double settle adds once", async () => {
    const id = await buyPlan("home");
    await settlePayment(id); await settlePayment(id);
    assert.equal((await months()).length, 1);
    assert.equal(await prisma.creditLot.count({ where: { userId: c.userId } }), 1);
  });
  it("callback and sweep race: one lot, one month", async () => {
    const id = await buyPlan("office");
    await prisma.payment.update({ where: { id }, data: { createdAt: new Date(Date.now() - 31 * 60_000) } });
    await Promise.all([settlePayment(id), sweepPending(new Date())]);
    assert.equal((await months()).length, 1);
    assert.equal(await prisma.creditLot.count({ where: { userId: c.userId } }), 1);
  });
  it("renewal while active starts at the current end; two renewals queue back to back", async () => {
    await settlePayment(await buyPlan("home"));
    await settlePayment(await buyPlan("home"));
    await settlePayment(await buyPlan("home"));
    const [a, b, d] = await months();
    assert.equal(b.startsAt.getTime(), a.endsAt.getTime());
    assert.equal(d.startsAt.getTime(), b.endsAt.getTime());
  });
  it("Office upgrade starts now and ends the Home month; Home lot keeps its expiry", async () => {
    await settlePayment(await buyPlan("home"));
    await age(10);
    const [home0] = await months();
    const homeLot = await prisma.creditLot.findUniqueOrThrow({ where: { id: home0.lotId } });
    const before = Date.now();
    await settlePayment(await buyPlan("office"));
    const [home, office] = await months();
    assert.ok(office.startsAt.getTime() >= before - 1000);
    assert.equal(home.endsAt.getTime(), office.startsAt.getTime());
    assert.equal((await prisma.creditLot.findUniqueOrThrow({ where: { id: home.lotId } })).expiresAt.getTime(), homeLot.expiresAt.getTime());
  });
  it("upgrade with a month paid ahead → 409 PLAN_QUEUED", async () => {
    await settlePayment(await buyPlan("home"));
    await settlePayment(await buyPlan("home"));
    const r = await buy({ plan: "office" });
    assert.deepEqual([r.status, r.body.message], [409, "PLAN_QUEUED"]);
  });
  it("Office then Home queues Home after Office", async () => {
    await settlePayment(await buyPlan("office"));
    await settlePayment(await buyPlan("home"));
    const [o, h] = await months();
    assert.deepEqual([o.plan, h.plan], ["office", "home"]);
    assert.equal(h.startsAt.getTime(), o.endsAt.getTime());
  });
  it("Home renewal settling after an Office upgrade lands after the Office month", async () => {
    await settlePayment(await buyPlan("home"));
    const homeRenewal = await buyPlan("home");
    // the Office payment is made while the Home renewal is still pending (only one pending plan payment: cancel-free path by settling order)
    await prisma.payment.update({ where: { id: homeRenewal }, data: { status: "failed" } }); // gateway unclear; it is re-checked later
    const office = await buyPlan("office");
    await settlePayment(office);
    assert.equal(await settlePayment(homeRenewal, "failed", true), "paid");
    const ms = await months();
    const o = ms.find((m) => m.plan === "office")!, h = ms.filter((m) => m.plan === "home").at(-1)!;
    assert.equal(h.startsAt.getTime(), o.endsAt.getTime());
  });
  it("second pending plan payment → 409 PLAN_PAYMENT_PENDING", async () => {
    await buyPlan("home");
    const r = await buy({ plan: "home" });
    assert.deepEqual([r.status, r.body.message], [409, "PLAN_PAYMENT_PENDING"]);
  });
  it("a plan payment left pending over 30 minutes does not block a new one", async () => {
    const old = await buyPlan("home");
    await prisma.payment.update({ where: { id: old }, data: { createdAt: new Date(Date.now() - 31 * 60_000) } });
    assert.equal((await buy({ plan: "home" })).status, 201);
  });
  it("two plan purchases at once (double click): one 409 PLAN_PAYMENT_PENDING", async () => {
    const rs = await Promise.all([buy({ plan: "home" }), buy({ plan: "home" })]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
  });
  it("payment lists name the plan", async () => {
    const id = await buyPlan("office");
    const mine = (await c.agent.get("/api/customer/credits")).body.payments.find((p: { id: string }) => p.id === id);
    assert.equal(mine.plan, "office");
  });
  it("bad body is refused", async () => {
    assert.deepEqual([(await buy({ plan: "gold" })).body.message], ["UNKNOWN_PLAN"]);
    assert.deepEqual([(await buy({ plan: "home", credits: 300 })).body.message], ["CREDITS_OUT_OF_RANGE"]);
  });
  it("plan credits are spent before bought credits", async () => {
    await giveLot(c.userId, "purchase", 100, 7000);
    await settlePayment(await buyPlan("home"));
    const quoteId = randomUUID();
    await prisma.$transaction((tx) => holdForQuote(tx, c.userId, 30, quoteId));
    const hold = await prisma.ledgerEntry.findFirstOrThrow({ where: { quoteId }, include: { lot: true } });
    assert.equal(hold.lot.source, "plan");
  });
  it("GET plan shows the active month and credits left", async () => {
    const none = await c.agent.get("/api/customer/plan");
    assert.equal(none.body.active, null);
    assert.deepEqual(none.body.plans.home, { credits: 300, off: 5, devices: 2, priceToman: 1_995_000 });
    await settlePayment(await buyPlan("home"));
    const r = (await c.agent.get("/api/customer/plan")).body;
    assert.deepEqual([r.active.plan, r.active.planCreditsLeft, r.active.priorityUsed, r.active.priorityLimit, r.active.devices], ["home", 300, 0, 4, []]);
    assert.deepEqual(r.paidAhead, []);
    const credits = (await c.agent.get("/api/customer/credits")).body;
    assert.deepEqual([credits.history[0].reason, credits.history[0].source], ["purchase", "plan"]);
  });
});
