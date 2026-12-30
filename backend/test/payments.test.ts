import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { customerAgent, type Agent, makeApp, ORIGIN, prisma, adminWithTotp } from "./helpers.js";
import { fakeGateway, useGateway, type FakeGateway, type PaymentGateway } from "../src/payments/gateway.js";
import { settlePayment, sweepPending } from "../src/payments/settle.js";

describe("buying credits", () => {
  let app: INestApplication;
  let c: { agent: Agent; userId: string; phone: string };
  let g: FakeGateway;
  const authorityOf = (url: string) => url.split("/").pop()!;
  const buy = (credits: number) => c.agent.post("/api/customer/payments").set("Origin", ORIGIN).send({ credits });
  const callback = (authority: string, status = "OK") => request(app.getHttpServer()).get(`/api/payments/callback?Authority=${authority}&Status=${status}`);
  const lots = (paymentId: string) => prisma.creditLot.count({ where: { paymentId } });

  before(async () => { app = await makeApp(); c = await customerAgent(app); });
  beforeEach(async () => { g = fakeGateway("http://api"); useGateway(g); await prisma.payment.updateMany({ where: { userId: c.userId, status: "pending" }, data: { status: "cancelled" } }); });
  after(async () => { useGateway(null); await app.close(); });

  it("customer buys 300: one pending payment, amount 1,995,000", async () => {
    const res = await buy(300);
    assert.equal(res.status, 201);
    assert.match(res.body.redirectUrl, /\/api\/payments\/fake\//);
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } });
    assert.deepEqual([p.status, p.amountToman, p.offPercent, p.credits, p.userId], ["pending", 1_995_000, 5, 300, c.userId]);
  });

  it("callback with OK credits once; a second callback changes nothing", async () => {
    const res = await buy(60);
    const a = authorityOf(res.body.redirectUrl);
    g.pay(a);
    const cb = await callback(a);
    assert.equal(cb.status, 302);
    assert.match(cb.headers.location, new RegExp(`/dashboard/my/credits\\?payment=${res.body.paymentId}$`));
    await callback(a);
    assert.equal(await lots(res.body.paymentId), 1);
    const lot = await prisma.creditLot.findFirstOrThrow({ where: { paymentId: res.body.paymentId } });
    assert.deepEqual([lot.credits, lot.tomanPerCredit, lot.source], [60, 7000, "purchase"]);
    const bal = (await c.agent.get("/api/customer/credits")).body;
    assert.ok(bal.available >= 60);
    assert.equal(bal.payments.find((p: { id: string }) => p.id === res.body.paymentId).status, "paid");
  });

  it("NOK still verifies: a paid payment is credited", async () => {
    const res = await buy(60);
    const a = authorityOf(res.body.redirectUrl);
    g.pay(a);
    await callback(a, "NOK");
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })).status, "paid");
  });

  it("a failed verify marks failed and adds nothing", async () => {
    const res = await buy(60);
    const a = authorityOf(res.body.redirectUrl);
    g.cancel(a);
    await callback(a, "OK");
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })).status, "failed");
    assert.equal(await lots(res.body.paymentId), 0);
  });

  it("verify timeout stays pending", async () => {
    const res = await buy(60);
    const slow: PaymentGateway = { request: g.request, verify: async () => { throw Object.assign(new Error("GATEWAY_TIMEOUT"), { status: 503 }); } };
    useGateway(slow);
    assert.equal(await settlePayment(res.body.paymentId), "pending");
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })).status, "pending");
  });

  it("pending payment closed tab is credited by the sweep, and an unpaid old one expires", async () => {
    const paid = await buy(60), unpaid = await buy(60);
    g.pay(authorityOf(paid.body.redirectUrl));
    await prisma.payment.updateMany({ where: { id: { in: [paid.body.paymentId, unpaid.body.paymentId] } }, data: { createdAt: new Date(Date.now() - 31 * 60_000) } });
    await sweepPending(new Date());
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: paid.body.paymentId } })).status, "paid");
    assert.equal(await lots(paid.body.paymentId), 1);
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: unpaid.body.paymentId } })).status, "expired");
  });

  it("callback and sweep race: one lot", async () => {
    const res = await buy(60);
    const a = authorityOf(res.body.redirectUrl);
    g.pay(a);
    await prisma.payment.update({ where: { id: res.body.paymentId }, data: { createdAt: new Date(Date.now() - 31 * 60_000) } });
    await Promise.all([callback(a), sweepPending(new Date()), callback(a)]);
    assert.equal(await lots(res.body.paymentId), 1);
  });

  it("a forged NOK before paying, then the real return, is credited", async () => {
    const res = await buy(60);
    const a = authorityOf(res.body.redirectUrl);
    await callback(a, "NOK");
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })).status, "failed");
    g.pay(a);
    await callback(a, "OK");
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })).status, "paid");
    assert.equal(await lots(res.body.paymentId), 1);
  });

  it("an unclear gateway answer keeps the payment pending", async () => {
    const res = await buy(60);
    useGateway({ request: g.request, verify: async () => ({ ok: false, code: "-9", final: false }) });
    await callback(authorityOf(res.body.redirectUrl), "OK");
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })).status, "pending");
  });

  it("the sweep re-checks a failed payment that was in fact paid", async () => {
    const res = await buy(60);
    const a = authorityOf(res.body.redirectUrl);
    await callback(a, "NOK"); // not paid yet → failed
    g.pay(a);
    await prisma.payment.update({ where: { id: res.body.paymentId }, data: { createdAt: new Date(Date.now() - 2 * 3_600_000) } });
    await sweepPending(new Date());
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })).status, "paid");
    assert.equal(await lots(res.body.paymentId), 1);
  });

  it("an expired payment that was paid after all is credited once by the daily check, for 48 hours", async () => {
    const res = await buy(60), old = await buy(60);
    for (const r of [res, old]) {
      await prisma.payment.update({ where: { id: r.body.paymentId }, data: { status: "expired", createdAt: new Date(Date.now() - (r === old ? 49 : 20) * 3_600_000) } });
      g.pay(authorityOf(r.body.redirectUrl));
    }
    await sweepPending(new Date(), false);
    assert.equal(await lots(res.body.paymentId), 0); // the 5-minute check doesn't ask again
    await Promise.all([sweepPending(new Date()), sweepPending(new Date())]);
    const status = async (r: { body: { paymentId: string } }) => (await prisma.payment.findUniqueOrThrow({ where: { id: r.body.paymentId } })).status;
    assert.deepEqual([await status(res), await lots(res.body.paymentId), await status(old), await lots(old.body.paymentId)], ["paid", 1, "expired", 0]);
  });
  it("the 5-minute sweep credits a paid pending payment and leaves failed ones to the daily one", async () => {
    const paid = await buy(60), failed = await buy(60);
    await callback(authorityOf(failed.body.redirectUrl), "NOK");
    for (const r of [paid, failed]) g.pay(authorityOf(r.body.redirectUrl));
    await prisma.payment.updateMany({ where: { id: { in: [paid.body.paymentId, failed.body.paymentId] } }, data: { createdAt: new Date(Date.now() - 31 * 60_000) } });
    await sweepPending(new Date(), false);
    const status = async (r: { body: { paymentId: string } }) => (await prisma.payment.findUniqueOrThrow({ where: { id: r.body.paymentId } })).status;
    assert.deepEqual([await status(paid), await status(failed)], ["paid", "failed"]);
  });

  it("4th pending payment is refused", async () => {
    for (let i = 0; i < 3; i++) assert.equal((await buy(60)).status, 201);
    const res = await buy(60);
    assert.deepEqual([res.status, res.body.message], [429, "TOO_MANY_PENDING"]);
  });

  it("out of range and signed-out visitors are refused; staff buy like any customer", async () => {
    assert.equal((await buy(29)).body.message, "CREDITS_OUT_OF_RANGE");
    const staff = (await adminWithTotp(app, "pay-staff@example.test")).agent;
    assert.equal((await staff.post("/api/customer/payments").set("Origin", ORIGIN).send({ credits: 60 })).status, 201);
    assert.equal((await request(app.getHttpServer()).post("/api/customer/payments").set("Origin", ORIGIN).send({ credits: 60 })).status, 401);
  });

  it("unknown authority on callback redirects without crediting", async () => {
    const cb = await callback("Fnope");
    assert.equal(cb.status, 302);
  });

  it("fake pay page pays and returns to the callback", async () => {
    const res = await buy(60);
    const a = authorityOf(res.body.redirectUrl);
    const page = await request(app.getHttpServer()).get(`/api/payments/fake/${a}/pay`);
    assert.equal(page.status, 302);
    assert.match(page.headers.location, new RegExp(`/api/payments/callback\\?Authority=${a}&Status=OK`));
  });
});
