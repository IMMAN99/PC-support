import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, type Agent, makeApp, ORIGIN, prisma, resetAll } from "./helpers.js";
import { giveLot, staff, VALID_SHEBA } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { isValidSheba } from "../src/credits/sheba.js";

describe("cash-outs", () => {
  let app: INestApplication;
  let billing: { agent: Agent; id: string }, finance: { agent: Agent; id: string }, support: { agent: Agent; id: string };
  const newCustomer = async (refundCredits = 0, price = 7000) => {
    const c = await customerAgent(app);
    if (refundCredits) await giveLot(c.userId, "refund", refundCredits, price);
    return c;
  };
  const request = (c: { agent: Agent }, body: Record<string, unknown>) =>
    c.agent.post("/api/customer/cashouts").set("Origin", ORIGIN).send({ sheba: VALID_SHEBA, holderName: "علی رضایی", ...body });
  const act = (a: { agent: Agent }, id: string, step: string, body: Record<string, unknown> = {}) => a.agent.post(`/api/admin/cashouts/${id}/${step}`).set("Origin", ORIGIN).send(body);

  before(async () => {
    app = await makeApp();
    await resetAll();
    billing = await staff(app, "co-billing@example.test", ["billing"]);
    finance = await staff(app, "co-finance@example.test", ["finance_manager"]);
    support = await staff(app, "co-support@example.test", ["support"]);
  });
  after(async () => { await app.close(); });

  it("Sheba checksum", () => {
    assert.equal(isValidSheba(VALID_SHEBA), true);
    assert.equal(isValidSheba(VALID_SHEBA.replace(/2$/, "3")), false);
    assert.equal(isValidSheba("IR12"), false);
  });

  it("above cashable and bad Sheba are refused", async () => {
    const c = await newCustomer(10);
    assert.equal((await request(c, { credits: 11 })).body.message, "NOT_ENOUGH_CASHABLE");
    assert.equal((await request(c, { credits: 5, sheba: "IR000000000000000000000000" })).body.message, "INVALID_SHEBA");
  });

  it("full flow: request → prepare → approve → paid, paying what was paid per credit", async () => {
    const c = await newCustomer(100, 6300);
    const r = await request(c, { credits: 100 });
    assert.equal(r.status, 201);
    assert.equal(r.body.amountToman, 630_000);
    assert.equal((await balanceOf(c.userId)).available, 0);
    assert.equal((await act(billing, r.body.id, "prepare")).status, 200);
    assert.equal((await act(finance, r.body.id, "approve")).status, 200);
    assert.equal((await act(billing, r.body.id, "paid", {})).body.message, "BANK_REF_REQUIRED");
    assert.equal((await act(billing, r.body.id, "paid", { bankRef: "12345678" })).status, 200);
    const row = await prisma.cashout.findUniqueOrThrow({ where: { id: r.body.id } });
    assert.deepEqual([row.status, row.preparedBy, row.approvedBy, row.paidBy, row.bankRef], ["paid", billing.id, finance.id, billing.id, "12345678"]);
    assert.equal((await balanceOf(c.userId)).available, 0);
  });

  it("a sign-in older than 10 minutes can't ask for a cash-out", async () => {
    const c = await newCustomer(20);
    await prisma.session.updateMany({ where: { userId: c.userId }, data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
    const r = await request(c, { credits: 10 });
    assert.deepEqual([r.status, r.body.message], [403, "FRESH_SIGN_IN_REQUIRED"]);
    assert.equal((await balanceOf(c.userId)).cashable, 20);
  });

  it("reject at prepare gives the credits back", async () => {
    const c = await newCustomer(20);
    const r = await request(c, { credits: 20 });
    assert.equal((await act(billing, r.body.id, "reject", {})).body.message, "REASON_REQUIRED");
    assert.equal((await act(billing, r.body.id, "reject", { reason: "نام صاحب حساب فرق دارد" })).status, 200);
    assert.equal((await balanceOf(c.userId)).available, 20);
  });

  it("credit that ran out during a rejected cash-out can be asked for again for 30 days", async () => {
    const c = await newCustomer(20);
    const r = await request(c, { credits: 20 });
    await prisma.creditLot.updateMany({ where: { userId: c.userId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await act(billing, r.body.id, "reject", { reason: "نام صاحب حساب فرق دارد" })).status, 200);
    assert.equal((await balanceOf(c.userId)).cashable, 20);
    assert.equal((await request(c, { credits: 20 })).status, 201);
  });
  it("customer cancels only while requested", async () => {
    const c = await newCustomer(20);
    const r = await request(c, { credits: 10 });
    assert.equal((await c.agent.post(`/api/customer/cashouts/${r.body.id}/cancel`).set("Origin", ORIGIN).send({})).status, 200);
    assert.equal((await balanceOf(c.userId)).available, 20);
    const r2 = await request(c, { credits: 10 });
    await act(billing, r2.body.id, "prepare");
    assert.equal((await c.agent.post(`/api/customer/cashouts/${r2.body.id}/cancel`).set("Origin", ORIGIN).send({})).status, 409);
  });

  it("billing alone can't reject a cash-out finance already approved", async () => {
    const c = await newCustomer(10);
    const r = await request(c, { credits: 10 });
    await act(billing, r.body.id, "prepare");
    await act(finance, r.body.id, "approve");
    assert.equal((await act(billing, r.body.id, "reject", { reason: "پس گرفتن" })).body.message, "POLICY_DENIED:approved-reject-needs-approver");
    assert.equal((await act(finance, r.body.id, "reject", { reason: "اشتباه بود" })).status, 200);
  });

  it("one open cash-out at a time", async () => {
    const c = await newCustomer(20);
    await request(c, { credits: 5 });
    assert.equal((await request(c, { credits: 5 })).body.message, "OPEN_CASHOUT_EXISTS");
  });

  it("double approve: one wins", async () => {
    const c = await newCustomer(10);
    const r = await request(c, { credits: 10 });
    await act(billing, r.body.id, "prepare");
    const res = await Promise.all([act(finance, r.body.id, "approve"), act(finance, r.body.id, "approve")]);
    assert.deepEqual(res.map((x) => x.status).sort(), [200, 409]);
  });

  it("the approver can't record it paid", async () => {
    const both = await staff(app, "co-both@example.test", ["finance_manager", "billing"]);
    const c = await newCustomer(10);
    const r = await request(c, { credits: 10 });
    await act(billing, r.body.id, "prepare");
    await act(both, r.body.id, "approve");
    assert.equal((await act(both, r.body.id, "paid", { bankRef: "999" })).body.message, "POLICY_DENIED:money-prepare-approve");
  });

  it("support sees balances, never a Sheba; billing sees the full Sheba", async () => {
    const c = await newCustomer(10);
    await request(c, { credits: 10 });
    const find = async (q: string) => (await support.agent.post("/api/admin/credits/search").set("Origin", ORIGIN).send({ q })).body.map((x: { id: string }) => x.id);
    const { phoneNumber } = await prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    assert.deepEqual(await find(phoneNumber!), [c.userId]);
    assert.deepEqual(await find(phoneNumber!.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)])), [c.userId]);
    assert.deepEqual([await find(phoneNumber!.slice(0, 10)), await find(phoneNumber!.slice(3)), await find("09")], [[], [], []]); // parts of a masked number find nobody
    // an account without a name carries its number as the name: that one is masked too
    assert.ok(!JSON.stringify((await support.agent.post("/api/admin/credits/search").set("Origin", ORIGIN).send({ q: phoneNumber })).body).includes(phoneNumber!));
    assert.ok(!JSON.stringify((await support.agent.get(`/api/admin/credits/${c.userId}`)).body).includes(phoneNumber!));
    assert.ok(!JSON.stringify((await billing.agent.get("/api/admin/cashouts")).body).includes(phoneNumber!));
    const bal = await support.agent.get(`/api/admin/credits/${c.userId}`);
    assert.deepEqual([bal.body.isOwner, bal.body.banned], [false, false]); // the page leaves out «ورود به حساب» for these
    assert.equal(bal.status, 200);
    assert.ok(!JSON.stringify(bal.body).includes(VALID_SHEBA));
    assert.equal((await support.agent.get("/api/admin/cashouts")).status, 403);
    const list = await billing.agent.get("/api/admin/cashouts?status=requested");
    assert.ok(JSON.stringify(list.body).includes(VALID_SHEBA));
  });

  it("audit details never contain the full Sheba", async () => {
    const rows = await prisma.auditLog.findMany({ where: { action: { startsWith: "cashout." } } });
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => !JSON.stringify(r.details).includes(VALID_SHEBA)));
    assert.ok(rows.some((r) => JSON.stringify(r.details).includes(VALID_SHEBA.slice(-4))));
  });

  it("6th cash-out request in a day is refused", async () => {
    const c = await newCustomer(100);
    for (let i = 0; i < 5; i++) {
      const r = await request(c, { credits: 1 });
      await c.agent.post(`/api/customer/cashouts/${r.body.id}/cancel`).set("Origin", ORIGIN).send({});
    }
    const r = await request(c, { credits: 1 });
    assert.deepEqual([r.status, r.body.message], [429, "TOO_MANY_CASHOUTS"]);
  });

  it("the customer sees their cash-outs with only the last 4 digits", async () => {
    const c = await newCustomer(10);
    await request(c, { credits: 3 });
    const me = (await c.agent.get("/api/customer/credits")).body;
    assert.equal(me.cashouts[0].shebaLast4, VALID_SHEBA.slice(-4));
    assert.ok(!JSON.stringify(me).includes(VALID_SHEBA));
  });
});
