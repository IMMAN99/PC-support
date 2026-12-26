import "./env.js";
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, customerAgent, makeApp, ORIGIN, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, type Customer, jobCast, post, type Tech } from "./job-helpers.js";
import { giveLot, staff } from "./money-helpers.js";
import { fakeGateway, useGateway, type FakeGateway } from "../src/payments/gateway.js";
import { settlePayment } from "../src/payments/settle.js";

const KEY = "credits.toman", URL = `/api/admin/settings/${KEY}`;

describe("the credit price is a setting", () => {
  let app: INestApplication, cast: Awaited<ReturnType<typeof jobCast>>, t1: Tech, g: FakeGateway;
  before(async () => {
    app = await makeApp(); await resetAll(); await resetRequests();
    cast = await jobCast(app, "cp"); t1 = cast.t1;
    g = fakeGateway("http://api"); useGateway(g);
  });
  const back = () => prisma.setting.deleteMany({ where: { key: { in: [KEY, "jobs.welcome_off_percent"] } } });
  afterEach(back);
  after(async () => { await back(); useGateway(null); await app.close(); });

  const put = (a: Agent, body: object) => a.put(URL).set("Origin", ORIGIN).send(body);
  const set = async (value: number) => assert.equal((await put(cast.md.agent, { value, reason: "تورم" })).status, 204);
  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const buy = (c: Customer, body: object) => post(c.agent, "/api/customer/payments", body as Record<string, unknown>);
  const noDiscount = () => prisma.setting.create({ data: { key: "jobs.welcome_off_percent", value: 0, updatedBy: "test" } });
  /** A job of `credits` for `c`, priced and accepted. */
  const accepted = async (credits: number, c: Customer, accept: Record<string, unknown> = {}, type?: "onsite") => {
    const { request } = await claimedRequest(app, t1, { customer: c, type });
    const q = await post(t1.agent, `/api/requests/${request.id}/quote`, { credits, reason: "کار آزمایشی" });
    const url = `/api/customer/requests/${request.code}/quotes/${q.body.id}`;
    return { request, id: q.body.id as string, url, res: await post(c.agent, `${url}/accept`, accept) };
  };
  const earned = async (quoteId: string) => (await prisma.techWalletEntry.findFirstOrThrow({ where: { quoteId, reason: "job_earning" } })).change;

  it("only an admin changes it, to a sensible number, with a reason that is recorded", async () => {
    for (const value of [0, 999, 7050, 7000.5, "8000", 100_100, null]) assert.deepEqual(said(await put(cast.md.agent, { value, reason: "تورم" })), [400, "INVALID_VALUE"], String(value));
    for (const reason of [undefined, "  ", "ab", "x".repeat(501)]) assert.deepEqual(said(await put(cast.md.agent, { value: 8000, reason })), [400, "REASON_REQUIRED"]);
    const support = await staff(app, "cp-support@example.test", ["support"]);
    for (const who of [support.agent, cast.finance.agent]) assert.equal((await put(who, { value: 8000, reason: "تورم" })).status, 403);
    assert.equal(await prisma.setting.count({ where: { key: KEY } }), 0);
    await set(8000);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "setting.changed", target: KEY }, orderBy: { createdAt: "desc" } });
    assert.deepEqual([log.actorId, log.details], [cast.md.id, { key: KEY, from: 7000, to: 8000, reason: "تورم" }]);
  });

  it("packs and plans follow it; a customer who saw the old amount is told the new one and pays nothing", async () => {
    const c = await customerAgent(app);
    await set(8000);
    assert.deepEqual(said(await buy(c, { credits: 60, amountToman: 420_000 })), [409, "PRICE_CHANGED:480000"]);
    assert.deepEqual(said(await buy(c, { plan: "home", amountToman: 1_995_000 })), [409, "PRICE_CHANGED:2280000"]);
    assert.equal(await prisma.payment.count({ where: { userId: c.userId } }), 0);
    const ok = await buy(c, { credits: 60, amountToman: 480_000 });
    assert.equal(ok.status, 201);
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: ok.body.paymentId } })).amountToman, 480_000);
    assert.equal((await c.agent.get("/api/customer/plan")).body.plans.home.priceToman, 2_280_000);
    // every page that shows Toman reads the same number
    const { request: r } = await claimedRequest(app, t1, { customer: c });
    assert.deepEqual([(await c.agent.get("/api/presence")).body.creditToman, (await c.agent.get("/api/customer/credits")).body.creditToman,
      (await c.agent.get(`/api/customer/requests/${r.code}`)).body.money.creditToman], [8000, 8000, 8000]);
  });

  it("a payment already at the bank keeps its price", async () => {
    const c = await customerAgent(app);
    const p = await buy(c, { credits: 60 });
    await set(8000);
    g.pay(p.body.redirectUrl.split("/").pop()!);
    assert.equal(await settlePayment(p.body.paymentId), "paid");
    const lot = await prisma.creditLot.findFirstOrThrow({ where: { paymentId: p.body.paymentId } });
    assert.deepEqual([lot.credits, lot.tomanPerCredit], [60, 7000]);
  });

  it("half old credits, half new: the technician is paid from what was really paid", async () => {
    await noDiscount();
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 15, 7000); await giveLot(c.userId, "purchase", 15, 8000);
    await set(8000);
    const j = await accepted(30, c);
    assert.equal(j.res.status, 200);
    await set(9000);
    assert.equal((await post(t1.agent, `/api/requests/${j.request.id}/quote/done`, { note: "انجام شد" })).status, 200);
    assert.equal((await post(c.agent, `${j.url}/confirm`)).status, 200);
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: j.id } });
    assert.deepEqual([q.tomanValue, q.creditToman], [225_000, 8000]);
    const pct = JSON.parse(JSON.stringify((await prisma.auditLog.findFirstOrThrow({ where: { action: "wallet.earned", details: { path: ["quoteId"], equals: j.id } } })).details)).percent as number;
    assert.ok(pct >= 70);
    assert.equal(await earned(j.id), 225_000 * pct / 100); // 157,500 at 70%
  });

  it("gift credit counts at the price of the day the customer accepted, not of the day it ends", async () => {
    await noDiscount();
    const c = await customerAgent(app);
    await giveLot(c.userId, "goodwill", 20, 0);
    const j = await accepted(20, c);
    await set(9000);
    await post(t1.agent, `/api/requests/${j.request.id}/quote/done`, { note: "انجام شد" });
    assert.equal((await post(c.agent, `${j.url}/confirm`)).status, 200);
    assert.ok([98_000, 105_000].includes(await earned(j.id)), "20 × 7,000 × 70% (75% at night)");
  });

  it("paid straight to the technician: the amount shown is the amount stored, and a refund is worth that day's price", async () => {
    await noDiscount();
    const c = await customerAgent(app);
    const stale = await accepted(40, c, { pay: "direct", amountToman: 270_000 }, "onsite");
    assert.deepEqual(said(stale.res), [409, "PRICE_CHANGED:280000"]);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: stale.id } })).status, "sent");
    assert.equal((await post(c.agent, `${stale.url}/accept`, { pay: "direct", amountToman: 280_000 })).status, 200);
    await post(t1.agent, `/api/requests/${stale.request.id}/quote/done`, { note: "انجام شد" });
    await set(9000);
    const d = await post(c.agent, `${stale.url}/dispute`, { reason: "درست نشد" });
    assert.equal((await post(cast.md.agent, `/api/admin/disputes/${d.body.id}/approve`, { note: "پذیرفته شد" })).status, 200);
    const lot = await prisma.creditLot.findFirstOrThrow({ where: { userId: c.userId, source: "refund" } });
    assert.deepEqual([lot.credits, lot.tomanPerCredit], [40, 7000]);
  });

  it("visit cost and urgent fee keep their day's price too", async () => {
    await set(8000);
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    const { holdVisitFee } = await import("../src/jobs/jobs.js"), { startUrgent } = await import("../src/jobs/urgent.js");
    const r = await prisma.serviceRequest.create({ data: { code: `CP-${Date.now()}`, type: "remote", category: "x", description: "x", customerId: c.userId } });
    await prisma.$transaction(async (tx) => { await holdVisitFee(tx, r.id, c.userId); await startUrgent(tx, r.id, c.userId, false); });
    assert.deepEqual((await prisma.quote.findMany({ where: { requestId: r.id } })).map((q) => q.creditToman), [8000, 8000]);
  });
});
