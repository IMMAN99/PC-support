import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, jobCast, post, priceId, SOFTWARE, WINDOWS, type Tech, accept } from "./job-helpers.js";
import { giveLot } from "./money-helpers.js";

describe("free check and quotes", () => {
  let app: INestApplication;
  let t1: Tech, t2: Tech;
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, t2 } = await jobCast(app, "jq"));
  });
  after(async () => { await app.close(); });

  it("free check once per phone and once per device", async () => {
    const a = await claimedRequest(app, t1);
    const ok = await post(t1.agent, `/api/requests/${a.request.id}/free-check`, { deviceId: " AB-12 " });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.minutes, 15);
    const sameCustomer = await claimedRequest(app, t1, { customer: a.customer });
    assert.deepEqual((await post(t1.agent, `/api/requests/${sameCustomer.request.id}/free-check`, { deviceId: "zz-99" })).body.message, "FREE_CHECK_USED");
    const sameDevice = await claimedRequest(app, t1);
    assert.deepEqual((await post(t1.agent, `/api/requests/${sameDevice.request.id}/free-check`, { deviceId: "ab-12" })).body.message, "FREE_CHECK_USED");
    assert.equal((await post(t1.agent, `/api/requests/${sameDevice.request.id}/free-check`, { deviceId: "x" })).status, 400);
    // only a keyed hash is kept: it still recognises the number and the device, and outlives the account without naming anyone
    const kept = await prisma.freeCheck.findUniqueOrThrow({ where: { requestId: a.request.id } });
    const q = await post(t1.agent, `/api/requests/${sameDevice.request.id}/quote`, { credits: 10, reason: "کار آزمایشی" });
    const { phone } = await prisma.quote.findUniqueOrThrow({ where: { id: q.body.id } });
    for (const v of [kept.phone, kept.deviceId, phone]) assert.match(v!, /^[0-9a-f]{64}$/);
  });
  it("free check is for remote requests only", async () => {
    const r = await claimedRequest(app, t1, { type: "onsite" });
    assert.deepEqual((await post(t1.agent, `/api/requests/${r.request.id}/free-check`, { deviceId: "on-1" })).body.message, "NOT_REMOTE");
  });
  it("only the assignee quotes", async () => {
    const r = await claimedRequest(app, t1);
    const res = await post(t2.agent, `/api/requests/${r.request.id}/quote`, { priceItemId: await priceId(SOFTWARE) });
    assert.deepEqual([res.status, res.body.message], [403, "NOT_YOUR_REQUEST"]);
  });
  it("quote from the price list stores the list price; the 50% welcome discount comes when the customer accepts", async () => {
    const r = await claimedRequest(app, t1);
    const res = await post(t1.agent, `/api/requests/${r.request.id}/quote`, { priceItemId: await priceId(SOFTWARE) });
    assert.equal(res.status, 201);
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: res.body.id } });
    assert.deepEqual([q.listCredits, q.offPercent, q.credits, q.status, q.kind], [30, 0, 30, "sent", "job"]);
    assert.deepEqual((await r.customer.agent.get(`/api/customer/requests/${r.request.code}`)).body.money.welcome, { percent: 50, left: 60 });
  });
  it("second customer job after a charged welcome job pays full price", async () => {
    const first = await claimedRequest(app, t1);
    const q1 = await post(t1.agent, `/api/requests/${first.request.id}/quote`, { priceItemId: await priceId(SOFTWARE) });
    await prisma.quote.update({ where: { id: q1.body.id }, data: { status: "charged", offPercent: 50, credits: 15 } });
    const second = await claimedRequest(app, t1, { customer: first.customer });
    assert.deepEqual((await first.customer.agent.get(`/api/customer/requests/${second.request.code}`)).body.money.welcome, { percent: 0, left: 0 });
  });
  it("the discount comes back when the discounted job was refunded, and only once", async () => {
    const first = await claimedRequest(app, t1);
    const priced = async (requestId: string) => (await post(t1.agent, `/api/requests/${requestId}/quote`, { priceItemId: await priceId(SOFTWARE) })).body;
    const q1 = await priced(first.request.id);
    await prisma.quote.update({ where: { id: q1.id }, data: { status: "charged", offPercent: 50, credits: 15, refundedAt: new Date() } });
    const second = await claimedRequest(app, t1, { customer: first.customer });
    const q2 = await priced(second.request.id);
    const welcome = async (code: string) => (await first.customer.agent.get(`/api/customer/requests/${code}`)).body.money.welcome.percent;
    assert.equal(await welcome(second.request.code), 50);
    await giveLot(first.customer.userId, "purchase", 100, 7000);
    assert.equal((await accept(first.customer, second.request.code, q2.id)).status, 200);
    await prisma.quote.update({ where: { id: q2.id }, data: { status: "charged" } });
    const third = await claimedRequest(app, t1, { customer: first.customer });
    assert.equal(await welcome(third.request.code), 0);
  });
  it("custom quote needs a reason", async () => {
    const r = await claimedRequest(app, t1);
    assert.deepEqual((await post(t1.agent, `/api/requests/${r.request.id}/quote`, { credits: 40 })).body.message, "INVALID_QUOTE");
    assert.deepEqual((await post(t1.agent, `/api/requests/${r.request.id}/quote`, { credits: 0, reason: "کار سخت" })).body.message, "INVALID_QUOTE");
    const ok = await post(t1.agent, `/api/requests/${r.request.id}/quote`, { credits: 40, reason: "دو نرم‌افزار و تنظیم شبکه" });
    assert.deepEqual([ok.status, ok.body.listCredits, ok.body.credits], [201, 40, 40]);
  });
  it("remote request can't use an onsite price item", async () => {
    const r = await claimedRequest(app, t1);
    const res = await post(t1.agent, `/api/requests/${r.request.id}/quote`, { priceItemId: await priceId(WINDOWS) });
    assert.deepEqual([res.status, res.body.message], [400, "PRICE_KIND"]);
  });
  it("a service that needs the office is refused on a home visit; in person, a remote service is fine", async () => {
    const r = await claimedRequest(app, t1, { type: "onsite" });
    const url = `/api/requests/${r.request.id}/quote`, repair = await priceId("تعمیر مادربرد و مدار تغذیه");
    await prisma.serviceRequest.update({ where: { id: r.request.id }, data: { visitChoice: "visit" } });
    assert.deepEqual((await post(t1.agent, url, { priceItemId: repair, credits: 200, reason: "تعویض قطعه" })).body.message, "PRICE_KIND");
    assert.equal((await post(t1.agent, url, { priceItemId: await priceId(SOFTWARE) })).status, 201);
    await prisma.serviceRequest.update({ where: { id: r.request.id }, data: { visitChoice: "office" } });
    // no fixed price: the technician writes the amount and why
    for (const bad of [{}, { credits: 200 }, { reason: "تعویض قطعه" }, { credits: 3001, reason: "تعویض قطعه" }])
      assert.deepEqual((await post(t1.agent, url, { priceItemId: repair, ...bad })).body.message, "INVALID_QUOTE", JSON.stringify(bad));
    const ok = await post(t1.agent, url, { priceItemId: repair, credits: 200, reason: "تعویض قطعه" });
    assert.deepEqual([ok.status, ok.body.listCredits, ok.body.reason], [201, 200, "تعویض قطعه"]);
    const d = (await t1.agent.get(`/api/requests/${r.request.id}`)).body;
    assert.equal(d.money.quotes.find((q: { listCredits: number }) => q.listCredits === 200).priceItemName, "تعمیر مادربرد و مدار تغذیه");
  });
  it("a fixed price can't be changed by the technician, and a hidden service can't be used", async () => {
    const r = await claimedRequest(app, t1), id = await priceId(SOFTWARE), url = `/api/requests/${r.request.id}/quote`;
    assert.equal((await post(t1.agent, url, { priceItemId: id, credits: 900, reason: "بیشتر" })).body.message, "INVALID_QUOTE");
    assert.equal(await prisma.quote.count({ where: { requestId: r.request.id } }), 0);
    await prisma.priceItem.update({ where: { id }, data: { active: false } });
    const res = await post(t1.agent, url, { priceItemId: id });
    await prisma.priceItem.update({ where: { id }, data: { active: true } });
    assert.deepEqual([res.status, res.body.message], [400, "INVALID_QUOTE"]);
  });
  it("a second service joins the first, before and after the customer's answer", async () => {
    const r = await claimedRequest(app, t1), url = `/api/requests/${r.request.id}/quote`;
    const a = await post(t1.agent, url, { priceItemId: await priceId(SOFTWARE) });
    const b = await post(t1.agent, url, { credits: 50, reason: "کار بیشتر از انتظار" });
    assert.deepEqual([b.status, (await prisma.quote.findUniqueOrThrow({ where: { id: a.body.id } })).status], [201, "sent"]);
    await prisma.quote.update({ where: { id: a.body.id }, data: { status: "accepted" } });
    assert.equal((await post(t1.agent, url, { credits: 50, reason: "دوباره" })).status, 201);
  });
  it("request detail shows money", async () => {
    const r = await claimedRequest(app, t1);
    await post(t1.agent, `/api/requests/${r.request.id}/free-check`, { deviceId: "det-1" });
    await post(t1.agent, `/api/requests/${r.request.id}/quote`, { priceItemId: await priceId(SOFTWARE) });
    const d = (await t1.agent.get(`/api/requests/${r.request.id}`)).body;
    assert.equal(d.money.freeCheck.minutes, 15);
    assert.deepEqual(d.money.quotes.map((q: { status: string; priceItemName: string }) => [q.status, q.priceItemName]), [["sent", SOFTWARE]]);
  });
});
