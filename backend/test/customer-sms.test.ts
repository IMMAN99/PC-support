import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { accept, claimedRequest, jobCast, post, priceId, refuse, SOFTWARE } from "./job-helpers.js";
import { customerAgent, makeApp, makeInside, prisma, resetAll, resetRequests } from "./helpers.js";
import { giveLot } from "./money-helpers.js";
import { fresh, messages, tehranAt } from "./reservation-helpers.js";
import { sweepCustomerSms } from "../src/jobs/customer-sms.js";
import { SmsError } from "../src/messaging/messaging.js";

const READY = "Price ready", REMINDER = "Price reminder", TAKEN = "Request taken";
const MIN = 60_000, HOUR = 60 * MIN, NOON = tehranAt("2026-12-26", 12), NIGHT = tehranAt("2026-12-26", 23);
const after_ = (d: Date, ms: number) => new Date(d.getTime() + ms);
const NONE = { ready: 0, reminded: 0, taken: 0 };
let seq = 0;
const request = (data: Record<string, unknown> = {}) => prisma.serviceRequest.create({ data: { code: `CS-${++seq}`, type: "remote", category: "x", description: "x",
  customerPhone: `0937${String(process.pid % 1000).padStart(3, "0")}${String(seq).padStart(4, "0")}`, status: "in_progress", ...data } });
const price = (requestId: string, at: Date, data: Record<string, unknown> = {}) => prisma.quote.create({ data: { requestId, kind: "job", status: "sent", listCredits: 30, credits: 30, createdAt: at, updatedAt: at, ...data } });
const bodies = async (to: string | null, subject: string) => (await messages(to, subject)).map((m) => m.body);

describe("messages to customers about prices", () => {
  before(async () => { await resetAll(); });
  beforeEach(async () => { await resetRequests(); await prisma.devOutbox.deleteMany(); });

  it("a price not seen for two minutes: one SMS at any hour, several together are one, and nothing more until the customer has looked", async () => {
    const r = await request();
    await price(r.id, NIGHT);
    await price(r.id, after_(NIGHT, MIN));
    assert.deepEqual(await sweepCustomerSms(after_(NIGHT, 2 * MIN - 1)), NONE);
    assert.deepEqual(await sweepCustomerSms(after_(NIGHT, 2 * MIN)), { ...NONE, ready: 1 });
    await price(r.id, after_(NIGHT, 5 * MIN)); // the SMS about the first two still stands
    assert.deepEqual(await sweepCustomerSms(after_(NIGHT, 8 * MIN)), NONE);
    assert.deepEqual(await bodies(r.customerPhone, READY), [r.code]);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerSeenAt: after_(NIGHT, 10 * MIN) } });
    assert.deepEqual(await sweepCustomerSms(after_(NIGHT, 13 * MIN)), NONE);
    await price(r.id, after_(NIGHT, 20 * MIN));
    assert.deepEqual(await sweepCustomerSms(after_(NIGHT, 32 * MIN)), { ...NONE, ready: 1 });
  });

  it("a price seen on the page sends nothing now, and one reminder a day later, only from 9 to 21", async () => {
    const r = await request({ customerSeenAt: after_(NIGHT, MIN) });
    await price(r.id, NIGHT);
    assert.deepEqual(await sweepCustomerSms(after_(NIGHT, 3 * MIN)), NONE);
    assert.deepEqual(await sweepCustomerSms(tehranAt("2026-12-27", 23.5)), NONE);
    assert.deepEqual(await sweepCustomerSms(tehranAt("2026-12-28", 8.9)), NONE);
    assert.deepEqual(await sweepCustomerSms(tehranAt("2026-12-28", 9)), { ...NONE, reminded: 1 });
    assert.deepEqual(await sweepCustomerSms(tehranAt("2026-12-28", 9.1)), NONE);
    assert.deepEqual(await sweepCustomerSms(tehranAt("2026-12-29", 12)), NONE);
    assert.deepEqual(await bodies(r.customerPhone, REMINDER), [r.code]);
    await price(r.id, tehranAt("2026-12-29", 12)); // a new price after that may tell again
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerSeenAt: tehranAt("2026-12-29", 11) } });
    assert.deepEqual(await sweepCustomerSms(tehranAt("2026-12-29", 12.1)), { ...NONE, ready: 1 });
    assert.deepEqual(await sweepCustomerSms(tehranAt("2026-12-30", 12)), { ...NONE, reminded: 1 });
  });

  it("an old price never gets «ready» or a reminder out of nowhere", async () => {
    const r = await request();
    await price(r.id, after_(NOON, -80 * HOUR));
    assert.deepEqual(await sweepCustomerSms(NOON), NONE);
  });

  it("taken back, answered, closed or a sample: nothing", async () => {
    for (const status of ["asked", "accepted", "cancelled", "declined"]) await price((await request()).id, NOON, { status });
    await price((await request({ status: "resolved" })).id, NOON);
    await price((await request({ isSample: true })).id, NOON);
    await price((await request()).id, NOON, { kind: "visit_fee" });
    assert.deepEqual(await sweepCustomerSms(after_(NOON, 3 * MIN)), NONE);
  });

  it("two rounds at once send one of each", async () => {
    const a = await request(), b = await request({ status: "assigned", assigneeId: "t", claimedAt: NOON }), c = await request();
    await price(a.id, NOON); await price(c.id, after_(NOON, -25 * HOUR));
    const rounds = await Promise.all([1, 2, 3].map(() => sweepCustomerSms(after_(NOON, 2 * MIN))));
    assert.deepEqual(["ready", "reminded", "taken"].map((k) => rounds.reduce((n, x) => n + x[k as keyof typeof x], 0)), [1, 1, 1]);
    assert.equal((await bodies(a.customerPhone, READY)).length + (await bodies(b.customerPhone, TAKEN)).length + (await bodies(c.customerPhone, REMINDER)).length, 3);
  });

  it("taken: once per request, not for a customer on the page, not long after", async () => {
    const taken = { status: "assigned", assigneeId: "t", claimedAt: NOON };
    const r = await request(taken), seen = await request({ ...taken, assigneeId: "t2", customerSeenAt: after_(NOON, 10_000) });
    await request({ ...taken, assigneeId: "t3", claimedAt: after_(NOON, -2 * HOUR) }); await request({ ...taken, assigneeId: "t4", isSample: true });
    assert.deepEqual(await sweepCustomerSms(after_(NOON, 20_000)), NONE); // the page, if it is open, has until then to ask
    assert.deepEqual(await sweepCustomerSms(after_(NOON, MIN)), { ...NONE, taken: 1 });
    assert.deepEqual(await bodies(r.customerPhone, TAKEN), [r.code]);
    assert.deepEqual(await bodies(seen.customerPhone, TAKEN), []);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { assigneeId: "u", claimedAt: after_(NOON, HOUR) } }); // released and taken by somebody else
    assert.deepEqual(await sweepCustomerSms(after_(NOON, HOUR + MIN)), NONE);
  });

  it("a refused SMS is tried once more after five minutes, then no more; a doubtful one isn't; neither stops the others", async () => {
    const r = await request(), doubt = await request(), other = await request({ status: "assigned", assigneeId: "t", claimedAt: NOON });
    const late = await request(), claimed = await request({ status: "assigned", assigneeId: "t2", claimedAt: NOON });
    await price(r.id, NOON); await price(doubt.id, NOON); await price(late.id, after_(NOON, -25 * HOUR));
    const log = console.error, lines: string[] = [], tried: string[] = []; console.error = (...a: unknown[]) => { lines.push(a.join(" ")); };
    const code = (k: string) => async (_to: string, c: string) => { tried.push(`${k} ${c}`); if (c === other.code) return true; throw new SmsError(c === doubt.code); };
    try {
      for (let m = 2; m < 24 * 60; m += 1) await sweepCustomerSms(after_(NOON, m * MIN), { ready: code("ready"), reminder: code("reminder"), taken: code("taken") });
      const times = (c: string) => tried.filter((t) => t.endsWith(c)).length;
      assert.deepEqual([times(r.code), times(doubt.code), times(late.code), times(claimed.code), times(other.code)], [2, 1, 2, 2, 1]);
      assert.ok(lines.every((l) => l.includes("CS-") && !l.includes(r.customerPhone!)), lines.join("\n")); // the code, never the number
    } finally { console.error = log; }
    const again = await request(), when: number[] = []; console.error = () => {};
    await price(again.id, NOON);
    try { for (let m = 2; m < 12; m++) await sweepCustomerSms(after_(NOON, m * MIN), { ready: async (_to, c) => { if (c !== again.code) return true; when.push(m); if (when.length === 1) throw new SmsError(false); return true; } }); } finally { console.error = log; }
    assert.deepEqual(when, [2, 7]);
  });

  it("taken back before the second try: nothing", async () => {
    const r = await request(), q = await price(r.id, NOON), log = console.error; let tries = 0; console.error = () => {};
    const send = { ready: async () => { tries++; throw new SmsError(false); } };
    try {
      await sweepCustomerSms(after_(NOON, 2 * MIN), send);
      await prisma.quote.update({ where: { id: q.id }, data: { status: "cancelled" } });
      await sweepCustomerSms(after_(NOON, 8 * MIN), send);
    } finally { console.error = log; }
    assert.equal(tries, 1);
  });

  it("taken back and sent again and again: at least half an hour between two, and the last one is told after it", async () => {
    const r = await request();
    for (let m = 0; m < 30; m += 3) {
      const q = await price(r.id, after_(NOON, m * MIN));
      for (const x of [1, 2]) await sweepCustomerSms(after_(NOON, (m + x) * MIN));
      if (m < 27) await prisma.quote.update({ where: { id: q.id }, data: { status: "cancelled" } });
    }
    assert.equal((await bodies(r.customerPhone, READY)).length, 1);
    await sweepCustomerSms(after_(NOON, 31 * MIN));
    assert.equal((await bodies(r.customerPhone, READY)).length, 1);
    await sweepCustomerSms(after_(NOON, 32 * MIN));
    assert.equal((await bodies(r.customerPhone, READY)).length, 2);
  });

  it("nothing to a blocked customer, nor about a visit that was taken", async () => {
    const user = (id: string, data: object) => prisma.user.create({ data: { id: `${id}-${process.pid}`, name: id, email: `${id}@sms.test`, role: "customer", phoneNumber: `0938${String(process.pid % 1000).padStart(3, "0")}000${id.length}`, ...data } });
    const blocked = await user("blocked", { banned: true }), over = await user("over", { banned: true, banExpires: after_(NOON, -HOUR) });
    for (const customerId of [blocked.id, over.id]) await price((await request({ customerId, customerPhone: null })).id, NOON);
    await request({ customerId: blocked.id, status: "assigned", assigneeId: "t", claimedAt: NOON });
    await request({ type: "onsite", status: "assigned", assigneeId: "t2", claimedAt: NOON });
    assert.deepEqual(await sweepCustomerSms(after_(NOON, 2 * MIN)), { ...NONE, ready: 1 });
    assert.equal((await bodies(over.phoneNumber, READY)).length, 1);
  });

  it("the request's updatedAt stays, and a provider that hangs doesn't hold the round up", async () => {
    const rows = await Promise.all(Array.from({ length: 150 }, () => request()));
    for (const r of rows) await price(r.id, NOON);
    let now = 0, most = 0;
    const slow = { ready: async () => { most = Math.max(most, ++now); await new Promise((ok) => setTimeout(ok, 20)); now--; return true; } };
    assert.equal((await sweepCustomerSms(after_(NOON, 2 * MIN), slow)).ready, 100); // 100 a round at 10 seconds each, ten at a time: under two minutes
    assert.equal(most, 10);
    assert.equal((await sweepCustomerSms(after_(NOON, 3 * MIN), slow)).ready, 50);
    for (const r of rows.slice(0, 5)) assert.deepEqual((await fresh(r.id)).updatedAt, r.updatedAt);
  });
});

describe("the customer's page: who counts as having seen it", () => {
  let app: INestApplication, cast: Awaited<ReturnType<typeof jobCast>>;
  before(async () => { await resetAll(); app = await makeApp(); cast = await jobCast(app, "csms"); });
  after(async () => { await app.close(); });

  it("only the customer's own open page; not a hidden tab, staff, another customer or an owner inside", async () => {
    const { request: r, customer: c } = await claimedRequest(app, cast.t1);
    const seenAt = async () => (await fresh(r.id)).customerSeenAt, url = `/api/customer/requests/${r.code}`;
    assert.equal((await c.agent.get(`${url}?hidden=1`)).status, 200);
    assert.equal((await (await customerAgent(app)).agent.get(url)).status, 404);
    await cast.t1.agent.get(`/api/requests/${r.id}`); await cast.md.agent.get(`/api/requests/${r.id}`); await c.agent.get("/api/customer/requests");
    assert.equal(await seenAt(), null);
    const before = (await fresh(r.id)).updatedAt;
    const res = await c.agent.get(url);
    assert.equal(res.headers["set-cookie"], undefined); // asking every 15 seconds leaves the browser's sign-in as it is
    assert.ok(await seenAt());
    for (const who of [cast.t1, cast.md]) { // not for the technician's eyes, nor the office's
      const body = (await who.agent.get(`/api/requests/${r.id}`)).body;
      for (const k of ["customerSeenAt", "priceSmsAt", "priceRemindedAt", "takenSmsAt", "smsFailedAt"]) assert.ok(!(k in body), k);
    }
    assert.deepEqual((await fresh(r.id)).updatedAt, before); // looking is no change of the request
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerSeenAt: null } });
    await makeInside(c.userId, cast.md.id);
    await prisma.user.update({ where: { id: cast.md.id }, data: { isOwner: true } });
    assert.equal((await c.agent.get(url)).status, 200);
    assert.equal(await seenAt(), null);
  });

  it("the real steps: the list says a price waits; an accepted or refused one sends nothing; the SMS goes to the number of the account", async () => {
    await prisma.devOutbox.deleteMany();
    const { request: r, customer: c } = await claimedRequest(app, cast.t1), send = async (p = "") => (await post(cast.t1.agent, `/api/requests/${r.id}/quote${p}`, { priceItemId: await priceId(SOFTWARE) })).body.id as string;
    await giveLot(c.userId, "purchase", 100, 7000);
    const waits = async () => (await c.agent.get("/api/customer/requests")).body[0].priceWaiting, later = () => sweepCustomerSms(after_(new Date(), 10 * MIN));
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { takenSmsAt: new Date(), customerPhone: "09120000001" } });
    assert.equal(await waits(), false);
    const first = await send();
    assert.equal(await waits(), true);
    assert.equal((await refuse(c, r.code, first)).status, 200);
    assert.equal(await waits(), false);
    assert.deepEqual(await later(), NONE);
    const second = await send();
    assert.equal((await accept(c, r.code, second)).status, 200); // this reads the page too
    assert.deepEqual(await later(), NONE);
    await prisma.quote.update({ where: { id: second }, data: { status: "not_fixed" } });
    await send();
    assert.deepEqual(await later(), { ...NONE, ready: 1 });
    assert.deepEqual(await bodies(c.phone, READY), [r.code]);
  });

  it("a service the customer already said yes to is held without a message", async () => {
    await prisma.devOutbox.deleteMany();
    const { request: r, customer: c } = await claimedRequest(app, cast.t2, { credits: 100 }), id = await priceId(SOFTWARE);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { takenSmsAt: new Date() } });
    const shown = (await c.agent.get(`/api/customer/requests/${r.code}`)).body.money.welcome, credits = 30 - Math.min(Math.floor(30 * shown.percent / 100), shown.left);
    const q = await post(c.agent, `/api/customer/requests/${r.code}/services`, { id, credits });
    assert.equal(q.status, 201, JSON.stringify(q.body));
    assert.equal((await post(cast.t2.agent, `/api/requests/${r.id}/quotes/${q.body.id}/send`)).body.status, "accepted");
    await sweepCustomerSms(after_(new Date(), 10 * MIN));
    assert.deepEqual(await bodies(c.phone, READY), []);
  });
});
