import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { accept, claimedRequest, confirm, type Customer, fullPrice, jobCast, post, priceId, refuse, SOFTWARE, type Tech, WINDOWS } from "./job-helpers.js";
import { giveLot } from "./money-helpers.js";
import { linesOff } from "../src/jobs/jobs.js";
import { sweepJobs } from "../src/jobs/sweep.js";
import { balanceOf } from "../src/credits/ledger.js";
import { releaseHeldWork } from "../src/applications/transitions.js";

const HOUR = 3_600_000;
const OFFICE = "نصب و تنظیم آفیس", EMAIL = "راه‌اندازی ایمیل", NET = "رفع مشکل اینترنت یا وای‌فای", VIRUS = "ویروس‌زدایی و پاک‌سازی سیستم";

describe("several services on one request", () => {
  let app: INestApplication, t1: Tech, t2: Tech, finance: { agent: import("./helpers.js").Agent };
  before(async () => {
    app = await makeApp(); await resetAll(); await resetRequests();
    ({ t1, t2, finance } = await jobCast(app, "sl"));
  });
  beforeEach(async () => { await prisma.devOutbox.deleteMany({ where: { subject: "Work finished" } }); });
  after(async () => { await app.close(); });

  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const add = (r: { id: string }, body: Record<string, unknown>, t = t1) => post(t.agent, `/api/requests/${r.id}/quote`, body);
  const line = async (r: { id: string }, body: Record<string, unknown>) => { const q = await add(r, body); assert.equal(q.status, 201, JSON.stringify(q.body)); return q.body.id as string; };
  const custom = (credits: number) => ({ credits, reason: `کار ${credits}` });
  const step = (r: { id: string }, id: string, what: string, body = {}, t = t1) => post(t.agent, `/api/requests/${r.id}/quotes/${id}/${what}`, body);
  const row = (id: string) => prisma.quote.findUniqueOrThrow({ where: { id } });
  const asked = async (r: { id: string }, c: Customer, name: string, over = {}) => {
    const p = await prisma.priceItem.findFirstOrThrow({ where: { name } });
    return (await prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId: c.userId, priceItemId: p.id, byCustomer: true, listCredits: p.credits ?? 0, credits: p.credits ?? 0, status: "asked", ...over } })).id;
  };
  const sms = () => prisma.devOutbox.findMany({ where: { subject: "Work finished" } });

  it("the discount: half of each service, in order, until the maximum is used up", () => {
    assert.deepEqual(linesOff([90, 30], 50, 60), [45, 15]);
    assert.deepEqual(linesOff([90, 90], 50, 60), [45, 15]);
    assert.deepEqual(linesOff([90, 30, 45], 50, 60), [45, 15, 0]);
    assert.deepEqual(linesOff([31], 50, 60), [15]);
    assert.deepEqual(linesOff([90], 50, 0), [0]);
    assert.deepEqual(linesOff([90], 0, 60), [0]);
  });

  it("ten services, each ending its own way, and the credits add up at every step", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 1000 });
      const ids: string[] = [];
      for (let i = 1; i <= 10; i++) ids.push(await line(r, custom(i * 10)));
      assert.deepEqual(said(await add(r, custom(5))), [409, "TOO_MANY_SERVICES"]);
      const sum = async () => { const b = await balanceOf(c.userId), spent = (await prisma.quote.aggregate({ where: { requestId: r.id, status: "charged" }, _sum: { credits: true } }))._sum.credits ?? 0; assert.equal(b.available + b.heldForJobs + spent, 1000); return b.heldForJobs; };
      assert.equal((await refuse(c, r.code, [ids[0], ids[1]])).status, 200);
      assert.equal(await sum(), 0);
      assert.equal((await accept(c, r.code, ids.slice(2, 9))).status, 200);
      assert.equal(await sum(), 420); // 30 … 90
      assert.equal((await step(r, ids[9], "remove")).status, 200);
      assert.deepEqual(said(await step(r, ids[2], "remove")), [409, "QUOTE_CHANGED"]);
      for (const i of [2, 3]) assert.equal((await step(r, ids[i], "not-done")).status, 200);
      assert.equal(await sum(), 350);
      for (const i of [4, 5, 6, 7]) assert.equal((await step(r, ids[i], "done")).status, 200);
      assert.equal(await sum(), 350);
      assert.equal((await sms()).length, 0); // one is still running
      assert.deepEqual(said(await post(t1.agent, `/api/requests/${r.id}/move`, { to: "resolved", note: "تمام" })), [409, "QUOTE_OPEN"]);
      assert.equal((await confirm(c, r.code, [ids[4], ids[5]])).status, 200);
      assert.equal(await sum(), 240);
      const d = await post(c.agent, `/api/customer/requests/${r.code}/quotes/${ids[6]}/dispute`, { reason: "درست نشد" });
      assert.deepEqual(said(await confirm(c, r.code, [ids[6], ids[7]])), [409, "QUOTE_CHANGED"]); // one of them has an objection
      assert.equal((await post(finance.agent, `/api/admin/disputes/${d.body.id}/approve`, { note: "پذیرفته شد" })).status, 200);
      assert.equal(await sum(), 170);
      assert.equal((await step(r, ids[8], "done")).status, 200);
      const told = await sms();
      assert.deepEqual([told.length, told[0].body], [1, r.code]);
      assert.equal((await post(t1.agent, `/api/requests/${r.id}/move`, { to: "resolved", note: "تمام" })).status, 200);
      assert.equal((await confirm(c, r.code, [ids[7], ids[8]])).status, 200);
      assert.equal(await sum(), 0);
      assert.deepEqual((await Promise.all(ids.map(row))).map((q) => q.status), ["declined", "declined", "not_fixed", "not_fixed", "charged", "charged", "not_fixed", "charged", "charged", "cancelled"]);
      const pay = await prisma.techWalletEntry.findMany({ where: { quoteId: { in: ids }, reason: "job_earning" } });
      assert.equal(pay.length, 4);
    });
  });

  it("the same service only once at a time, with a number, and never one that doesn't fit", async () => {
    const { request: r } = await claimedRequest(app, t1), office = await priceId(OFFICE);
    const two = await add(r, { priceItemId: office, count: 2 });
    assert.deepEqual([two.status, two.body.listCredits, two.body.quantity], [201, 60, 2]);
    assert.deepEqual(said(await add(r, { priceItemId: office })), [409, "SERVICE_ALREADY_OPEN"]);
    assert.equal((await step(r, two.body.id, "remove")).status, 200);
    assert.equal((await add(r, { priceItemId: office })).status, 201);
    for (const count of [0, 21, 1.5, "2", null]) assert.deepEqual(said(await add(r, { priceItemId: await priceId(NET), count })), [400, "INVALID_QUOTE"], String(count));
    assert.deepEqual(said(await add(r, { priceItemId: await priceId(WINDOWS) })), [400, "PRICE_KIND"]);
    const seen = await asked(r, { userId: null } as never, WINDOWS); // however it got there
    assert.deepEqual(said(await step(r, seen, "send")), [400, "PRICE_KIND"]);
  });

  it("the discount covers the accepted services together, and the page and the server agree on the total", async () => {
    const make = async () => { const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 500 }); return { r, c, ids: [await line(r, custom(90)), await line(r, custom(30)), await line(r, custom(45))] }; };
    const all = await make();
    assert.deepEqual(said(await accept(all.c, all.r.code, all.ids, { credits: 165 })), [409, "TOTAL_CHANGED:105"]);
    assert.equal((await balanceOf(all.c.userId)).heldForJobs, 0);
    assert.equal((await accept(all.c, all.r.code, all.ids, { credits: 105 })).status, 200);
    assert.deepEqual((await Promise.all(all.ids.map(row))).map((q) => [q.credits, q.offPercent]), [[45, 50], [15, 50], [45, 0]]);
    const some = await make();
    await refuse(some.c, some.r.code, some.ids[0]);
    assert.equal((await accept(some.c, some.r.code, some.ids.slice(1), { credits: 38 })).status, 200); // 30 − 15 + 45 − 22
    // a later service of the same request gets what is left of the 60: 60 − 37
    const more = await line(some.r, custom(100));
    assert.equal((await accept(some.c, some.r.code, more, { credits: 77 })).status, 200);
    // another request of the same person gets none
    const next = await claimedRequest(app, t1, { customer: some.c }), q = await line(next.request, custom(20));
    assert.equal((await accept(some.c, next.request.code, q, { credits: 20 })).status, 200);
  });

  it("two first requests accepted at the same moment: one discount", async () => {
    for (let i = 0; i < 10; i++) {
      const a = await claimedRequest(app, t1, { credits: 500 }), b = await claimedRequest(app, t2, { customer: a.customer, type: "onsite" });
      const qa = await line(a.request, custom(90)), qb = (await add(b.request, custom(90), t2)).body.id as string;
      const res = await Promise.all([accept(a.customer, a.request.code, qa, { credits: 45 }), accept(a.customer, b.request.code, qb, { credits: 45 })]);
      assert.deepEqual(res.map((x) => x.body.message ?? "ok").sort(), ["TOTAL_CHANGED:90", "ok"], `round ${i}`);
      assert.equal((await balanceOf(a.customer.userId)).heldForJobs, 45);
    }
  });

  it("too few credits for all: refused as a whole, and fewer services work", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 100 });
      const ids = [await line(r, custom(40)), await line(r, custom(40)), await line(r, custom(40))];
      assert.deepEqual(said(await accept(c, r.code, ids)), [409, "NOT_ENOUGH_CREDITS"]);
      assert.deepEqual([(await balanceOf(c.userId)).available, (await row(ids[0])).status], [100, "sent"]);
      assert.equal((await accept(c, r.code, ids.slice(0, 2))).status, 200);
    });
  });

  it("credits bought at two prices are shared out line by line", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1);
      await giveLot(c.userId, "purchase", 40, 7000); await giveLot(c.userId, "purchase", 40, 8000);
      const ids = [await line(r, custom(30)), await line(r, custom(30))];
      assert.equal((await accept(c, r.code, ids)).status, 200);
      assert.deepEqual((await Promise.all(ids.map(row))).map((q) => q.tomanValue), [210_000, 10 * 7000 + 20 * 8000]);
      const d = (await t1.agent.get(`/api/requests/${r.id}`)).body.money.quotes as { payToman: number }[];
      assert.ok([147_000, 157_500].includes(d[0].payToman), String(d[0].payToman)); // 70%, or 75% at night
    });
  });

  it("someone else's service, a wrong list and a wrong total are refused", async () => {
    const a = await claimedRequest(app, t1, { credits: 100 }), qa = await line(a.request, custom(20));
    const b = await claimedRequest(app, t2, { credits: 100 }), qb = (await add(b.request, custom(20), t2)).body.id as string;
    assert.equal((await accept(a.customer, a.request.code, [qa, qb], { credits: 40 })).status, 404);
    assert.equal((await accept(b.customer, a.request.code, qa, { credits: 20 })).status, 404);
    for (const ids of [[], "x", ["x"], [qa, qa], null]) assert.deepEqual(said(await post(a.customer.agent, `/api/customer/requests/${a.request.code}/services/accept`, { ids, credits: 20 })), [400, "INVALID_SERVICES"]);
    for (const credits of [undefined, "10", 9.5]) assert.deepEqual(said(await accept(a.customer, a.request.code, qa, { credits })), [400, "INVALID_TOTAL"]);
    assert.equal((await step(a.request, qb, "remove")).status, 404);
    assert.deepEqual(said(await step(a.request, qa, "done")), [409, "QUOTE_CHANGED"]);
  });

  it("the technician removes a service while the customer accepts it: one wins, nothing stays held", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 100 });
      for (let i = 0; i < 20; i++) {
        const id = await line(r, custom(20));
        const res = await Promise.all([accept(c, r.code, id, { credits: 20 }), step(r, id, "remove")]);
        assert.deepEqual(res.map((x) => x.status).sort(), [200, 409], `round ${i}`);
        assert.equal((await balanceOf(c.userId)).heldForJobs, (await row(id)).status === "accepted" ? 20 : 0);
        if ((await row(id)).status === "accepted") await step(r, id, "not-done");
      }
      assert.equal((await balanceOf(c.userId)).available, 100);
    });
  });

  // the other side's transaction is still open when the technician's request arrives
  const during = async (work: (tx: import("../src/jobs/jobs.js").Tx) => Promise<unknown>, then: () => Promise<{ status: number; body: { message?: string } }>) => {
    let next!: ReturnType<typeof then>;
    await prisma.$transaction(async (tx) => { await work(tx); next = Promise.resolve(then()); await new Promise((ok) => setTimeout(ok, 700)); });
    return said(await next);
  };

  it("the technician closes the request while the customer's yes is being saved: it stays open", async () => {
    const { request: r } = await claimedRequest(app, t1, { credits: 20 });
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "in_progress" } });
    const id = await line(r, custom(20));
    const res = await during((tx) => tx.quote.update({ where: { id }, data: { status: "accepted", payMethod: "credits" } }),
      () => post(t1.agent, `/api/requests/${r.id}/move`, { to: "resolved", note: "تمام" }));
    assert.deepEqual(res, [409, "QUOTE_OPEN"]);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "in_progress");
  });

  it("a price that is being saved while the request is handed back doesn't stay behind as an offer", async () => {
    const { request: r } = await claimedRequest(app, t1, { credits: 20 });
    const res = await during(async (tx) => {
      await tx.$queryRaw`SELECT id FROM service_request WHERE id = ${r.id} FOR UPDATE`;
      await tx.quote.create({ data: { requestId: r.id, kind: "job", technicianId: t1.userId, customerId: r.customerId, reason: "کار", listCredits: 20, credits: 20, status: "sent" } });
    }, () => post(t1.agent, `/api/requests/${r.id}/release`));
    assert.equal(res[0], 200);
    assert.equal(await prisma.quote.count({ where: { requestId: r.id, status: "sent" } }), 0);
  });

  it("the last running service ends by a hand-back: the customer hears about the finished one at the next check by day, not a day later", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 100 });
      const done = await line(r, custom(20)), running = await line(r, custom(30));
      assert.equal((await accept(c, r.code, [done, running])).status, 200);
      await step(r, done, "done");
      const noon = new Date(new Date().toISOString().slice(0, 10) + "T09:00:00Z"); // 12:30 in Tehran
      await sweepJobs(noon);
      assert.equal((await sms()).length, 0); // one still runs
      await prisma.setting.upsert({ where: { key: "jobs.dispute_hours" }, create: { key: "jobs.dispute_hours", value: 1, updatedBy: "test" }, update: { value: 1 } });
      try {
        await prisma.quote.update({ where: { id: done }, data: { doneAt: new Date(Date.now() - 5 * HOUR) } });
        await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "assigned" } });
        assert.equal((await post(t1.agent, `/api/requests/${r.id}/release`)).status, 200);
        await sweepJobs(new Date(noon.getTime() + 12 * HOUR)); // night
        assert.equal((await sms()).length, 0);
        await sweepJobs(noon);
        assert.deepEqual((await sms()).map((m) => m.body), [r.code]);
        assert.ok((await row(done)).toldAt);
        await prisma.quote.update({ where: { id: done }, data: { toldAt: null } });
        assert.equal((await post(c.agent, `/api/customer/requests/${r.code}/quotes/${done}/dispute`, { reason: "درست نشد" })).status, 201); // not told yet: the time to object hasn't started
        await prisma.quote.update({ where: { id: done }, data: { toldAt: noon } }); // nothing left untold for the tests below
      } finally { await prisma.setting.deleteMany({ where: { key: "jobs.dispute_hours" } }); }
    });
  });

  it("a service the customer already said yes to is held when the technician takes it; with too few credits it waits", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 70 });
      const yes = await asked(r, c, NET, { agreed: true }), short = await asked(r, c, VIRUS, { agreed: true }), plain = await asked(r, c, SOFTWARE), none = await asked(r, c, OFFICE, { agreed: true, listCredits: 0, credits: 0 });
      assert.deepEqual((await step(r, yes, "send")).body, { id: yes, status: "accepted", short: false });
      assert.deepEqual((await step(r, short, "send")).body, { id: short, status: "sent", short: true });
      assert.deepEqual((await step(r, plain, "send")).body, { id: plain, status: "sent", short: false });
      assert.deepEqual(said(await step(r, none, "send")), [400, "INVALID_QUOTE"]); // no fixed price: the amount and why
      assert.equal((await step(r, none, "send", { credits: 50, reason: "تعویض قطعه" })).body.status, "sent");
      assert.deepEqual(said(await step(r, plain, "send")), [409, "QUOTE_CHANGED"]);
      assert.equal((await balanceOf(c.userId)).heldForJobs, 45);
      assert.deepEqual(said(await add(r, { priceItemId: await priceId(EMAIL) })), [400, "REASON_REQUIRED"]); // the customer chose; one more needs a why
    });
  });

  it("paid straight to the technician: each finished service owes the company its share, and no SMS goes out", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { type: "onsite" });
      const ids = [await line(r, custom(40)), await line(r, custom(60))];
      assert.deepEqual(said(await accept(c, r.code, ids, { pay: "direct", amountToman: 690_000 })), [409, "PRICE_CHANGED:700000"]);
      assert.equal((await accept(c, r.code, ids, { pay: "direct", amountToman: 700_000 })).status, 200);
      await step(r, ids[0], "done"); await step(r, ids[1], "not-done");
      assert.deepEqual((await prisma.techWalletEntry.findMany({ where: { quoteId: { in: ids } } })).map((e) => e.change), [-42_000]);
      assert.equal((await sms()).length, 0);
    });
  });

  it("finished while another service runs: told after a day, by day, and charged 48 hours after that", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 100 });
      const ids = [await line(r, custom(20)), await line(r, custom(30))];
      await accept(c, r.code, ids);
      await step(r, ids[0], "done");
      const noon = new Date(); noon.setUTCHours(9, 0, 0, 0); const night = new Date(noon.getTime() + 10 * HOUR); // 12:30 and 22:30 in Tehran
      const old = (h: number) => prisma.quote.update({ where: { id: ids[0] }, data: { doneAt: new Date(noon.getTime() - h * HOUR) } });
      await old(20); await sweepJobs(noon);
      assert.deepEqual([(await sms()).length, (await row(ids[0])).toldAt], [0, null]);
      await old(60); await sweepJobs(night);
      assert.deepEqual([(await sms()).length, (await row(ids[0])).status], [0, "done"], "not at night, and not charged before being told");
      await sweepJobs(noon); await sweepJobs(noon);
      assert.deepEqual([(await sms()).length, (await row(ids[0])).status], [1, "done"]);
      assert.equal((await post(c.agent, `/api/customer/requests/${r.code}/quotes/${ids[0]}/dispute`, { reason: "درست نشد" })).status, 201, "48 hours to object from the SMS");
      await prisma.dispute.deleteMany({ where: { quoteId: ids[0] } });
      await prisma.quote.update({ where: { id: ids[0] }, data: { toldAt: new Date(noon.getTime() - 49 * HOUR) } });
      await sweepJobs(noon);
      assert.equal((await row(ids[0])).status, "charged");
      const e = await prisma.techWalletEntry.findFirstOrThrow({ where: { quoteId: ids[0], reason: "job_earning" } });
      assert.equal(e.availableAt!.getTime(), noon.getTime() - HOUR);
    });
  });

  it("an open price from before this change still works", async () => {
    const c = await customerAgent(app); await giveLot(c.userId, "purchase", 100, 7000);
    const { request: r } = await claimedRequest(app, t1, { customer: c });
    const old = await prisma.quote.create({ data: { requestId: r.id, kind: "job", technicianId: t1.userId, customerId: c.userId, listCredits: 30, offPercent: 50, credits: 15, status: "sent" } });
    assert.equal((await c.agent.get(`/api/customer/requests/${r.code}`)).body.money.quotes[0].credits, 30);
    assert.equal((await accept(c, r.code, old.id, { credits: 15 })).status, 200);
    assert.equal((await step(r, old.id, "done")).status, 200);
    assert.equal((await confirm(c, r.code, old.id)).status, 200);
  });

  // last: it ends t1's session
  it("giving the request back: finished work stays, the rest waits for the next technician, and credits come back once", async () => {
    await fullPrice(async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 200 });
      const wanted = await asked(r, c, NET);
      const done = await line(r, { priceItemId: await priceId(OFFICE), reason: "لازم است" }), held = await line(r, { priceItemId: await priceId(EMAIL), reason: "لازم است" }), idea = await line(r, { priceItemId: await priceId(SOFTWARE), reason: "پیشنهاد" });
      assert.equal((await accept(c, r.code, [done, held])).status, 200);
      await step(r, done, "done");
      await prisma.$transaction((tx) => releaseHeldWork(tx, t1.userId, null, "suspended"));
      await prisma.technicianApplication.updateMany({ where: { userId: t1.userId }, data: { status: "approved" } });
      assert.deepEqual((await Promise.all([done, held, idea, wanted].map(row))).map((q) => q.status), ["done", "cancelled", "cancelled", "asked"]);
      assert.deepEqual([(await balanceOf(c.userId)).available, (await balanceOf(c.userId)).heldForJobs], [170, 30]);
      await prisma.serviceRequest.updateMany({ where: { assigneeId: t2.userId, status: { in: ["assigned", "in_progress"] } }, data: { status: "appointment_scheduled" } });
      assert.equal((await post(t2.agent, `/api/queue/${r.id}/claim`)).status, 200);
      const list = (await t2.agent.get(`/api/requests/${r.id}`)).body.money.quotes as { id: string; status: string; priceItemName: string }[];
      const waiting = list.filter((q) => q.status === "asked");
      assert.deepEqual(waiting.map((q) => q.priceItemName).sort(), [EMAIL, NET].sort());
      const again = waiting.find((q) => q.priceItemName === EMAIL)!.id;
      assert.equal((await step(r, again, "send", {}, t2)).status, 200);
      assert.equal((await accept(c, r.code, again)).status, 200);
      assert.equal((await step(r, again, "not-done", {}, t2)).status, 200);
      assert.equal((await balanceOf(c.userId)).available, 170);
      assert.equal((await confirm(c, r.code, done)).status, 200);
      assert.deepEqual((await prisma.techWalletEntry.findMany({ where: { quoteId: done, reason: "job_earning" } })).map((e) => e.technicianId), [t1.userId]);
    });
  });
});
