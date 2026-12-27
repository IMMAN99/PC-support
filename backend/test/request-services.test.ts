import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, customerAgent, makeApp, ORIGIN, prisma, REMOTE_REQUEST, resetAll, resetRequests, withHumanCheck } from "./helpers.js";
import { claimedRequest, fullPrice, jobCast, post, priceId, SOFTWARE, type Tech, WINDOWS } from "./job-helpers.js";
import { giveLot } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";

const OFFICE = "نصب و تنظیم آفیس", FILES = "بازیابی فایل پاک‌شده", NET = "رفع مشکل اینترنت یا وای‌فای", UNKNOWN = "نمی‌دانم، بررسی کنید";

describe("a request with services", () => {
  let app: INestApplication, t1: Tech, admin: Agent;
  before(async () => { app = await makeApp(); await resetAll(); await resetRequests(); ({ t1 } = await jobCast(app, "rs")); admin = (await adminWithTotp(app)).agent; });
  after(async () => { await app.close(); });

  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const ONSITE = { type: "onsite", visitChoice: "office" };
  const send = async (c: { agent: Agent }, body: Record<string, unknown>) => {
    const { category: _, ...rest } = { ...REMOTE_REQUEST, ...body } as Record<string, unknown>;
    return withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send({ ...rest, ...("category" in body ? { category: body.category } : {}) });
  };
  const linesOf = async (code: string) => (await prisma.quote.findMany({ where: { request: { code }, kind: "job" }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] }));
  const one = (name: string, count?: number) => priceId(name).then((id) => ({ id, ...(count ? { count } : {}) }));

  it("each chosen service waits as asked, in the form's order, with today's credits and nothing held", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    const r = await send(c, { ...ONSITE, services: [await one(WINDOWS), await one(FILES, 2), await one(OFFICE, 3)] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const lines = await linesOf(r.body.code);
    assert.deepEqual(lines.map((q) => [q.status, q.byCustomer, q.agreed, q.quantity, q.listCredits, q.credits, q.technicianId]),
      [["asked", true, false, 1, 90, 90, null], ["asked", true, false, 2, 0, 0, null], ["asked", true, false, 3, 90, 90, null]]);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { code: r.body.code } })).category, `${WINDOWS}، ${FILES}، ${OFFICE}`);
    assert.deepEqual([(await balanceOf(c.userId)).available, (await balanceOf(c.userId)).heldForJobs], [100, 0]);
  });

  it("no service means the technician looks first; an older page with only a category still books", async () => {
    const c = await customerAgent(app);
    const a = await send(c, { services: [] }), b = await send(c, { category: "سایر" });
    const cat = async (r: { body: { code: string } }) => (await prisma.serviceRequest.findUniqueOrThrow({ where: { code: r.body.code } })).category;
    assert.deepEqual([await cat(a), await cat(b)], [UNKNOWN, "سایر"]);
    assert.equal((await linesOf(a.body.code)).length, 0);
    const home = await customerAgent(app); await giveLot(home.userId, "purchase", 100, 7000);
    const v = await send(home, { type: "onsite", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱", services: [] });
    assert.deepEqual([(await home.agent.get(`/api/customer/requests/${v.body.code}`)).body.money.home, (await c.agent.get(`/api/customer/requests/${a.body.code}`)).body.money.home], [true, false]);
    assert.deepEqual(said(await send(await customerAgent(app), {})), [400, "FIELD_REQUIRED:category"]);
  });

  it("a wrong, hidden or unsuitable service is refused and no request is made", async () => {
    const c = await customerAgent(app), before = await prisma.serviceRequest.count();
    const hidden = await prisma.priceItem.create({ data: { name: "پنهان", kind: "remote", credits: 10, active: false } });
    const office = await one(OFFICE), visit = { type: "onsite", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" };
    try {
      let i = 0;
      for (const [body, services] of [[{}, "x"], [{}, [null]], [{}, [{ id: 5 }]], [{}, [{ id: "\u0000" }]], [{}, [{ id: "11111111-1111-4111-8111-111111111111" }]], [{}, [{ id: hidden.id }]],
        [{}, [office, office]], [{}, [{ ...office, count: 0 }]], [{}, [{ ...office, count: 21 }]], [{}, [{ ...office, count: 1.5 }]],
        [{}, [await one(WINDOWS)]], [{}, [await one(FILES)]], [visit, [await one(FILES)]], [{}, Array.from({ length: 11 }, () => office)]] as [object, unknown][]) {
        const who = i++ % 4 ? c : await customerAgent(app); // five sends a minute for each person
        assert.deepEqual(said(await send(who, { ...body, services })), [400, "INVALID_SERVICES"], JSON.stringify(services));
      }
    } finally { await prisma.priceItem.delete({ where: { id: hidden.id } }); }
    assert.equal(await prisma.serviceRequest.count(), before);
  });

  it("the same form sent again makes no second set of services", async () => {
    const c = await customerAgent(app), body = { clientKey: "services-twice-1", services: [await one(OFFICE), await one(NET)] };
    const [a, b] = await Promise.all([send(c, body), send(c, body)]), again = await send(c, body);
    assert.deepEqual([b.body.code, again.body.code], [a.body.code, a.body.code]);
    assert.equal((await linesOf(a.body.code)).length, 2);
  });

  it("a service added during the job: seen price, held only when the technician takes it, and taken back before that", async () => {
    const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 100 });
    const add = (body: Record<string, unknown>, who: { agent: Agent } = c) => post(who.agent, `/api/customer/requests/${r.code}/services`, body);
    const net = await priceId(NET), software = await priceId(SOFTWARE);
    assert.deepEqual(said(await add({ id: net, credits: 45 })), [409, "TOTAL_CHANGED:23"]); // the first job's discount
    const a = await add({ id: net, credits: 23 });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal((await balanceOf(c.userId)).heldForJobs, 0);
    assert.deepEqual(said(await add({ id: net, credits: 23 })), [409, "SERVICE_ALREADY_OPEN"]);
    assert.deepEqual(said(await add({ id: await priceId(WINDOWS), credits: 45 })), [400, "INVALID_SERVICES"]);
    assert.deepEqual(said(await add({ id: "\u0000", credits: 45 })), [400, "INVALID_SERVICES"]);
    assert.deepEqual(said(await add({ id: software, count: 21, credits: 1 })), [400, "INVALID_SERVICES"]);
    assert.deepEqual(said(await add({ id: software })), [400, "INVALID_TOTAL"]);
    assert.equal((await add({ id: software, credits: 15 }, await customerAgent(app))).status, 404);
    assert.equal((await prisma.staffMessage.findFirstOrThrow({ where: { userId: t1.userId, target: r.id, kind: "service_added" } })).code, r.code);
    assert.deepEqual((await post(t1.agent, `/api/requests/${r.id}/quotes/${a.body.id}/send`)).body.status, "accepted");
    assert.equal((await balanceOf(c.userId)).heldForJobs, 23);
    const remove = (id: string) => post(c.agent, `/api/customer/requests/${r.code}/services/remove`, { ids: [id] });
    assert.deepEqual(said(await remove(a.body.id)), [409, "QUOTE_CHANGED"]); // from here only the technician ends it
    const b = await add({ id: software, credits: 15 });
    assert.equal((await remove(b.body.id)).status, 200);
    assert.deepEqual(said(await post(t1.agent, `/api/requests/${r.id}/quotes/${b.body.id}/send`)), [409, "QUOTE_CHANGED"]);
    assert.equal((await add({ id: software, credits: 15 })).status, 201);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "resolved" } });
    assert.deepEqual(said(await add({ id: await priceId(OFFICE), credits: 15 })), [409, "REQUEST_CHANGED"]);
  });

  it("the discount the customer saw is used up before the technician takes the service: it asks again, nothing is held for it", async () => {
    const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 300 });
    const add = (id: string, credits: number, count = 1) => post(c.agent, `/api/customer/requests/${r.code}/services`, { id, credits, count });
    const net = await add(await priceId(NET), 23), big = await add(await priceId(SOFTWARE), 60, 4); // each seen with the whole discount left
    assert.deepEqual([net.status, big.status], [201, 201], JSON.stringify([net.body, big.body]));
    const send = async (id: string) => (await post(t1.agent, `/api/requests/${r.id}/quotes/${id}/send`)).body;
    assert.deepEqual(await send(big.body.id), { id: big.body.id, status: "accepted", short: false });
    assert.deepEqual(await send(net.body.id), { id: net.body.id, status: "sent", short: false });
    assert.equal((await balanceOf(c.userId)).heldForJobs, 60);
  });

  it("a hand-back keeps the customer's yes on a service nobody took yet, and holds nothing", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 100 });
      const a = await post(c.agent, `/api/customer/requests/${r.code}/services`, { id: await priceId(NET), credits: 45 });
      assert.equal((await post(t1.agent, `/api/requests/${r.id}/release`)).status, 200);
      const q = await prisma.quote.findUniqueOrThrow({ where: { id: a.body.id } });
      assert.deepEqual([q.status, q.agreed, q.credits, (await balanceOf(c.userId)).available], ["asked", true, 45, 100]);
    });
  });

  it("without a fixed price the customer says yes only after the amount is written; ten open services at most", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { type: "onsite", credits: 100 });
      const a = await post(c.agent, `/api/customer/requests/${r.code}/services`, { id: await priceId(FILES), credits: 0 });
      assert.equal(a.status, 201, JSON.stringify(a.body));
      assert.equal((await post(t1.agent, `/api/requests/${r.id}/quotes/${a.body.id}/send`, { credits: 40, reason: "هارد خراب است" })).body.status, "sent");
      assert.equal((await balanceOf(c.userId)).heldForJobs, 0);
      for (let i = 0; i < 9; i++) await prisma.quote.create({ data: { requestId: r.id, kind: "job", status: "sent", listCredits: 5, credits: 5, reason: "کار" } });
      assert.deepEqual(said(await post(c.agent, `/api/customer/requests/${r.code}/services`, { id: await priceId(NET), credits: 45 })), [409, "TOO_MANY_SERVICES"]);
    });
  });

  it("the filter and the statistics know the services, the first option and the older problem types", async () => {
    await resetRequests();
    const c = await customerAgent(app);
    const a = await send(c, { services: [await one(OFFICE), await one(NET)] }), b = await send(c, { services: [] }), old = await send(c, { category: "سایر" });
    const found = async (topic: string) => ((await admin.get(`/api/admin/requests?${new URLSearchParams({ topic })}`)).body as { code: string }[]).map((x) => x.code);
    assert.deepEqual([await found(NET), await found(UNKNOWN), await found("سایر")], [[a.body.code], [b.body.code], [old.body.code]]);
    assert.deepEqual((await admin.post("/api/admin/requests/search").set("Origin", ORIGIN).send({ topic: OFFICE })).body.items.map((x: { code: string }) => x.code), [a.body.code]);
    assert.deepEqual(said(await admin.get("/api/admin/requests?topic=x")), [400, "UNKNOWN_TOPIC"]);
    const top = (await admin.get("/api/admin/stats?period=1w")).body.topCategories as { topic: string; count: number }[];
    assert.deepEqual(top.map((t) => t.topic).sort(), [OFFICE, NET, UNKNOWN, "سایر"].sort());
  });
});
