import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, createRequest, customerAgent, makeApp, ORIGIN, prisma, REMOTE_REQUEST, resetAll, resetRequests, withHumanCheck } from "./helpers.js";
import { accept, claimedRequest, confirm, type Customer, fullPrice, jobCast, post, priceId, type Tech, WINDOWS } from "./job-helpers.js";
import { giveLot, staff } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { eraseOldRequests } from "../src/retention/retention.js";
import { closedDays } from "../src/reservations/closing.js";
import { openDays } from "../src/reservations/office-days.js";
import { releaseHeldWork } from "../src/applications/transitions.js";
import { claim } from "../src/requests/moves.js";

const FEE = 50, NOTE = "پیچ‌گوشتی و فن یدک بیاور", TEXT = "فن لپ‌تاپ خراب است و باید حضوری عوض شود";
const NET = "رفع مشکل اینترنت یا وای‌فای", BOARD = "تعمیر مادربرد و مدار تغذیه";
const ADDRESS = "تهران، خیابان آزمایشی ۱۲، واحد ۳";

describe("handover to in-person service", () => {
  let app: INestApplication, t1: Tech, t2: Tech, remoteOnly: Tech, support: { agent: Agent; id: string }, md: { agent: Agent; id: string }, day: { day: string; slot: number };
  before(async () => {
    app = await makeApp(); await resetAll(); await resetRequests();
    ({ t1, t2, md } = await jobCast(app, "ho"));
    const cast = await jobCast(app, "hr"); remoteOnly = cast.t1;
    await prisma.technicianProfile.update({ where: { userId: remoteOnly.userId }, data: { onSite: false } });
    support = await staff(app, "ho-support@example.test", ["support"]);
    const d = openDays(await closedDays(), new Date()).at(-1)!;
    day = { day: d.day, slot: d.slots[0] };
  });
  after(async () => { await app.close(); });

  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const ok = (r: { status: number; body: unknown }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r; };
  const row = (id: string) => prisma.serviceRequest.findUniqueOrThrow({ where: { id } });
  const hand = (r: { id: string }, body: Record<string, unknown> = {}, t = t1) => post(t.agent, `/api/requests/${r.id}/handover`, { text: TEXT, note: NOTE, ...body });
  const place = (c: Customer, code: string, body: Record<string, unknown> = {}) => post(c.agent, `/api/customer/requests/${code}/place`, { place: "office", ...day, agreed: true, ...body });
  const HOME = { place: "visit", address: ADDRESS, neighbourhood: "یوسف‌آباد", cost: FEE };
  const quote = async (r: { id: string }, body: Record<string, unknown>) => ok(await post(t1.agent, `/api/requests/${r.id}/quote`, body), 201).body as unknown as { id: string };
  const custom = (credits: number) => ({ credits, reason: `کار ${credits}` });
  const line = (id: string) => prisma.quote.findUniqueOrThrow({ where: { id } });
  const money = async (c: Customer) => { const b = await balanceOf(c.userId); return [b.available, b.heldForJobs]; };
  const sms = (c: Customer, subject: string) => prisma.devOutbox.findMany({ where: { recipient: c.phone, subject } });
  /** An online request that t1 has handed over. */
  const handed = async (opts: { credits?: number; customer?: Customer; body?: Record<string, unknown> } = {}) => {
    const x = await claimedRequest(app, t1, opts);
    ok(await hand(x.request, opts.body));
    return { r: x.request, c: x.customer };
  };

  describe("data and rules", () => {
    it("a waiting handover doesn't count toward the limit of open requests, others do", async () => {
      const { c } = await handed();
      for (let i = 0; i < 3; i++) await createRequest(app, {}, c);
      assert.deepEqual(said(await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send(REMOTE_REQUEST)), [429, "OPEN_REQUEST_LIMIT"]);
    });

    it("deleting the account cancels it and erases the texts", async () => {
      const { r, c } = await handed();
      ok(await c.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({}), 204);
      const x = await row(r.id);
      assert.deepEqual([x.status, x.handoverText, x.handoverNote], ["cancelled", null, null]);
    });

    it("the texts and the neighbourhood are erased with the address after 12 months", async () => {
      const { r, c } = await handed({ credits: 100 });
      ok(await place(c, r.code, { ...HOME, note: "زنگ دوم" }));
      ok(await post(c.agent, `/api/customer/requests/${r.code}/cancel`));
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { closedAt: new Date(Date.now() - 400 * 86_400_000) } });
      await eraseOldRequests();
      const x = await row(r.id);
      assert.deepEqual([x.handoverText, x.handoverNote, x.choiceNote, x.neighbourhood, x.address], [null, null, null, null, null]);
      assert.ok(x.personalDataErasedAt);
    });

    it("an admin can cancel it, a technician can't touch it, and staff can filter by it", async () => {
      const { r } = await handed();
      assert.deepEqual(said(await post(t1.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "نه" })), [403, "NOT_YOUR_REQUEST"]);
      const list = ok(await md.agent.get("/api/admin/requests?status=awaiting_choice")).body as unknown as { id: string }[];
      assert.ok(list.some((x) => x.id === r.id));
      ok(await post(md.agent, `/api/admin/requests/${r.id}/cancel`, { note: "به خواست مشتری" }));
      assert.equal((await row(r.id)).status, "cancelled");
    });
  });

  describe("the technician hands over", () => {
    it("every service ends the right way and the credits add up", async () => {
      await fullPrice(async () => {
        const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 500 });
        const done = (await quote(r, custom(40))).id, running = (await quote(r, custom(60))).id, own = (await quote(r, custom(20))).id;
        ok(await accept(c, r.code, [done, running]));
        const wish = (await prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId: c.userId, priceItemId: await priceId(NET), byCustomer: true, listCredits: 45, credits: 45, status: "asked" } })).id;
        ok(await post(t1.agent, `/api/requests/${r.id}/quotes/${done}/done`));
        assert.deepEqual(await money(c), [400, 100]);
        ok(await hand(r, { services: [{ id: await priceId(WINDOWS), count: 1 }, { id: await priceId(NET) }] }));
        assert.deepEqual(await money(c), [460, 40]);
        assert.deepEqual(await Promise.all([done, running, own, wish].map(async (x) => (await line(x)).status)), ["done", "not_fixed", "cancelled", "asked"]);
        const asked = await prisma.quote.findMany({ where: { requestId: r.id, status: "asked" } });
        assert.deepEqual(asked.map((q) => q.listCredits).sort(), [45, 90]); // the network service was asked for already: once
        const x = await row(r.id);
        assert.deepEqual([x.status, x.type, x.assigneeId, x.handoverText, x.handoverNote, x.handedOverById], ["awaiting_choice", "remote", null, TEXT, NOTE, t1.userId]);
        // finished work is still confirmed and paid
        assert.equal((await sms(c, "Work finished")).length, 1);
        ok(await confirm(c, r.code, done));
        assert.equal(await prisma.techWalletEntry.count({ where: { quoteId: done, reason: "job_earning" } }), 1);
      });
    });

    it("the request leaves the technician: no more access, free for another job, the customer gets one SMS with the code", async () => {
      const { r, c } = await handed();
      assert.equal((await t1.agent.get(`/api/requests/${r.id}`)).status, 403);
      assert.equal((await post(t1.agent, `/api/requests/${r.id}/phone`)).status, 403);
      const next = await createRequest(app, {}, await customerAgent(app));
      ok(await post(t1.agent, `/api/queue/${next.id}/claim`));
      assert.deepEqual((await sms(c, "In-person service needed")).map((m) => m.body), [r.code]);
      assert.deepEqual(said(await hand(r)), [403, "NOT_YOUR_REQUEST"]);
      const q = JSON.stringify((await t2.agent.get("/api/queue")).body);
      assert.ok(!q.includes(r.id));
    });

    it("refuses an in-person request, a stranger, bad texts and bad services", async () => {
      const { request: on } = await claimedRequest(app, t1, { type: "onsite" });
      assert.deepEqual(said(await hand(on)), [409, "NOT_REMOTE"]);
      const { request: r } = await claimedRequest(app, t1);
      assert.deepEqual(said(await hand(r, {}, t2)), [403, "NOT_YOUR_REQUEST"]);
      for (const text of [undefined, "", "کوتاه", "x".repeat(1001), 5]) assert.equal((await hand(r, { text })).status, 400, String(text));
      assert.equal((await hand(r, { note: "x".repeat(1001) })).status, 400);
      const id = await priceId(WINDOWS);
      for (const services of ["x", [{ id: "nope" }], [{ id }, { id }], [{ id, count: 0 }]]) assert.deepEqual(said(await hand(r, { services })), [400, "INVALID_SERVICES"]);
      assert.equal((await row(r.id)).status, "assigned");
      ok(await hand(r, { note: undefined }));
      assert.equal((await row(r.id)).handoverNote, null);
    });

    it("an urgent fee stays with the technician who answered in time, and the request isn't urgent any more", async () => {
      const c = await customerAgent(app); await giveLot(c.userId, "purchase", 200, 7000);
      await prisma.technicianPresence.upsert({ where: { userId: t1.userId }, create: { userId: t1.userId, available: true, lastSeenAt: new Date() }, update: { available: true, lastSeenAt: new Date() } });
      await prisma.serviceRequest.updateMany({ where: { assigneeId: t1.userId }, data: { assigneeId: null, status: "cancelled" } });
      const r = await createRequest(app, { urgent: true }, c);
      ok(await post(t1.agent, `/api/queue/${r.id}/claim`));
      ok(await hand(r));
      const fee = await prisma.quote.findFirstOrThrow({ where: { requestId: r.id, kind: "urgent_fee" } });
      assert.deepEqual([fee.status, fee.refundedAt, fee.technicianId], ["charged", null, t1.userId]);
      const x = await row(r.id);
      assert.deepEqual([x.urgent, x.urgentUntil, x.priority], [false, null, false]); // the paid place at the top of the queue ends too
      // somebody took it in time, so a later cancel by the next technician doesn't take that back
      ok(await place(c, r.code));
      await prisma.serviceRequest.updateMany({ where: { assigneeId: t2.userId }, data: { status: "cancelled" } });
      ok(await post(t2.agent, `/api/queue/${r.id}/claim`));
      ok(await post(t2.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "مشتری منصرف شد" }));
      assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: fee.id } })).refundedAt, null);
      assert.equal(await prisma.techWalletEntry.count({ where: { quoteId: fee.id, reason: "earning_reversal" } }), 0);
    });

    it("a subscriber's own priority stays, and the texts go to the number the customer has now", async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1);
      const now = "09361112233";
      await prisma.user.update({ where: { id: c.userId }, data: { phoneNumber: now } });
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { priority: true, urgent: true } }); // urgent on the plan: no fee
      ok(await hand(r));
      assert.equal((await row(r.id)).priority, true);
      assert.equal((await prisma.devOutbox.findMany({ where: { recipient: now, subject: "In-person service needed" } })).length, 1);
    });

    it("the customer accepts, adds or takes back at the same moment: nothing stays held", async () => {
      await fullPrice(async () => {
        for (let i = 0; i < 6; i++) {
          const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 300 });
          const q = (await quote(r, custom(70))).id, net = await priceId(NET);
          const [h] = await Promise.all([hand(r), post(c.agent, `/api/customer/requests/${r.code}/services/accept`, { ids: [q], credits: 70 }), post(c.agent, `/api/customer/requests/${r.code}/services`, { id: net, credits: 45 })]);
          ok(h);
          assert.deepEqual(await money(c), [300, 0]);
          assert.equal(await prisma.quote.count({ where: { requestId: r.id, status: { in: ["sent", "accepted"] } } }), 0);
        }
      });
    });
  });

  describe("the customer's choice", () => {
    it("sees the technician's text and the cost, never the note for the next technician or a name", async () => {
      const { r, c } = await handed();
      const d = ok(await c.agent.get(`/api/customer/requests/${r.code}`)).body as unknown as { status: string; handover: unknown };
      assert.equal(d.status, "awaiting_choice");
      assert.deepEqual(d.handover, { text: TEXT, fee: FEE, officeOnly: false });
      assert.ok(!JSON.stringify(d).includes(NOTE));
    });

    it("office: no cost, and it waits in the in-person queue for approved technicians and the city lead", async () => {
      const { r, c } = await handed();
      await prisma.staffMessage.deleteMany({ where: { target: r.id } }); // the ones about the online request
      ok(await place(c, r.code, { note: "صبح بهتر است" }));
      const x = await row(r.id);
      assert.deepEqual([x.type, x.status, x.visitChoice, x.address, x.choiceNote, x.preferredDay?.toISOString().slice(0, 10)], ["onsite", "new", "office", null, "صبح بهتر است", day.day]);
      assert.deepEqual(await money(c), [0, 0]);
      const told = await prisma.staffMessage.findMany({ where: { target: r.id }, select: { userId: true, kind: true } });
      assert.ok(told.some((m) => m.kind === "onsite_waiting"));
      assert.ok(!told.some((m) => m.userId === remoteOnly.userId));
    });

    it("home: the cost is held at this moment, once, with the address, neighbourhood and point", async () => {
      const { r, c } = await handed({ credits: 80 });
      ok(await place(c, r.code, { ...HOME, location: { lat: 35.72, lng: 51.4 } }));
      const x = await row(r.id);
      assert.deepEqual([x.visitChoice, x.address, x.neighbourhood, x.locationLat, x.locationLng], ["visit", ADDRESS, "یوسف‌آباد", 35.72, 51.4]);
      assert.deepEqual(await money(c), [30, FEE]);
      assert.deepEqual(said(await place(c, r.code, HOME)), [409, "STATUS_CHANGED"]);
      assert.deepEqual(await money(c), [30, FEE]);
      ok(await post(c.agent, `/api/customer/requests/${r.code}/cancel`)); // nobody has accepted yet
      assert.deepEqual(await money(c), [80, 0]);
    });

    it("refuses what isn't agreed, complete, open or in Tehran, and changes nothing", async () => {
      const { r, c } = await handed({ credits: 80 });
      const no = async (body: Record<string, unknown>, status: number, message?: string) => { const x = await place(c, r.code, body); assert.equal(x.status, status, JSON.stringify([body, x.body])); if (message) assert.equal(x.body.message, message); };
      await no({ agreed: undefined }, 400, "CONSENT_REQUIRED");
      await no({ agreed: "yes" }, 400, "CONSENT_REQUIRED");
      await no({ place: "moon" }, 400, "INVALID_VISIT_CHOICE");
      await no({ ...HOME, address: undefined }, 400, "FIELD_REQUIRED:address");
      await no({ ...HOME, neighbourhood: "" }, 400, "FIELD_REQUIRED:neighbourhood");
      await no({ ...HOME, location: { lat: 32.6, lng: 51.6 } }, 400, "OUTSIDE_TEHRAN");
      await no({ day: "2026-01-02" }, 409, "DAY_CLOSED");
      await no({ slot: 7 }, 400, "INVALID_DAY");
      await no({ ...HOME, cost: FEE - 1 }, 409, `COST_CHANGED:${FEE}`);
      await no({ ...HOME, cost: undefined }, 409, `COST_CHANGED:${FEE}`);
      const poor = await handed({ credits: 10 });
      assert.deepEqual(said(await place(poor.c, poor.r.code, HOME)), [409, "NOT_ENOUGH_CREDITS"]);
      assert.deepEqual([(await row(poor.r.id)).status, (await row(poor.r.id)).address], ["awaiting_choice", null]);
      assert.equal((await place(poor.c, r.code)).status, 404);
      assert.deepEqual([(await row(r.id)).status, ...await money(c)], ["awaiting_choice", 80, 0]);
    });

    it("an office-only service refuses a home visit until the customer takes it out", async () => {
      const { r, c } = await handed({ credits: 80, body: { services: [{ id: await priceId(BOARD) }] } });
      assert.equal(((await c.agent.get(`/api/customer/requests/${r.code}`)).body.handover as { officeOnly: boolean }).officeOnly, true);
      assert.deepEqual(said(await place(c, r.code, HOME)), [409, "OFFICE_ONLY"]);
      const q = await prisma.quote.findFirstOrThrow({ where: { requestId: r.id, status: "asked" } });
      ok(await post(c.agent, `/api/customer/requests/${r.code}/services/remove`, { ids: [q.id] }));
      ok(await place(c, r.code, HOME));
    });

    it("back to online help, and handed over a second time", async () => {
      const { r, c } = await handed({ body: { services: [{ id: await priceId(WINDOWS) }, { id: await priceId(NET) }] } });
      ok(await post(c.agent, `/api/customer/requests/${r.code}/online`));
      const x = await row(r.id);
      assert.deepEqual([x.status, x.type, x.visitChoice, x.assigneeId], ["new", "remote", null, null]);
      const asked = await prisma.quote.findMany({ where: { requestId: r.id, status: "asked" } });
      assert.deepEqual(asked.map((q) => q.listCredits), [45]); // Windows can't be done remotely
      assert.deepEqual(said(await post(c.agent, `/api/customer/requests/${r.code}/online`)), [409, "STATUS_CHANGED"]);
      await prisma.serviceRequest.updateMany({ where: { assigneeId: t2.userId }, data: { status: "cancelled" } });
      ok(await post(t2.agent, `/api/queue/${r.id}/claim`));
      ok(await hand(r, { text: "متن تازه برای مشتری", note: undefined }, t2));
      const y = await row(r.id);
      assert.deepEqual([y.status, y.handoverText, y.handoverNote, y.handedOverById], ["awaiting_choice", "متن تازه برای مشتری", null, t2.userId]);
    });

    it("closing: finished work is still paid and the request is done; without any it is cancelled", async () => {
      await fullPrice(async () => {
        const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 100 });
        const q = (await quote(r, custom(40))).id;
        ok(await accept(c, r.code, q)); ok(await post(t1.agent, `/api/requests/${r.id}/quotes/${q}/done`)); ok(await hand(r));
        ok(await post(c.agent, `/api/customer/requests/${r.code}/close`));
        const x = await row(r.id);
        assert.equal(x.status, "resolved"); assert.ok(x.closedAt);
        ok(await confirm(c, r.code, q));
        assert.deepEqual(await money(c), [60, 0]);
        const none = await handed();
        ok(await post(none.c.agent, `/api/customer/requests/${none.r.code}/close`));
        assert.equal((await row(none.r.id)).status, "cancelled");
        assert.deepEqual(said(await post(none.c.agent, `/api/customer/requests/${none.r.code}/close`)), [409, "STATUS_CHANGED"]);
      });
    });

    it("a choice sent while the request is just being closed waits, sees it and holds nothing", async () => {
      const { r, c } = await handed({ credits: 80 });
      let sent!: Promise<{ status: number; body: { message?: string } }>;
      await prisma.$transaction(async (tx) => {
        await tx.serviceRequest.update({ where: { id: r.id }, data: { status: "cancelled" } });
        sent = place(c, r.code, HOME).then((x) => x);
        await new Promise((done) => setTimeout(done, 700)); // long enough to reach the row
      });
      assert.deepEqual(said(await sent), [409, "STATUS_CHANGED"]);
      assert.equal((await row(r.id)).status, "cancelled");
      assert.deepEqual(await money(c), [80, 0]);
    });

    it("two presses, or the choice against closing and against customer service: one wins and the credits fit", async () => {
      for (let i = 0; i < 6; i++) {
        const { r, c } = await handed({ credits: 80 });
        const rival = [() => place(c, r.code, HOME), () => post(c.agent, `/api/customer/requests/${r.code}/close`), () => post(support.agent, `/api/admin/requests/${r.id}/online`)][i % 3];
        const res = await Promise.all([place(c, r.code, HOME), rival()]);
        const x = await row(r.id), [, held] = await money(c);
        assert.ok(res.every((a) => a.status === 200 || a.status === 409), JSON.stringify(res.map((a) => a.body)));
        assert.equal(held, x.type === "onsite" && x.status === "new" ? FEE : 0, `${i} ${x.status}`);
        assert.equal(await prisma.quote.count({ where: { requestId: r.id, kind: "visit_fee", status: "accepted" } }), held / FEE);
      }
    });
  });

  describe("a handover by mistake", () => {
    const back = (r: { id: string }, a = support.agent) => post(a, `/api/admin/requests/${r.id}/online`);
    it("customer service returns it before and after the choice, with the visit cost", async () => {
      const one = await handed();
      ok(await back(one.r));
      assert.deepEqual([(await row(one.r.id)).status, (await row(one.r.id)).type], ["new", "remote"]);
      const two = await handed({ credits: 80 });
      ok(await place(two.c, two.r.code, HOME));
      ok(await back(two.r));
      const x = await row(two.r.id);
      assert.deepEqual([x.type, x.visitChoice, x.address, x.neighbourhood, x.locationLat, x.preferredDay, x.preferredDate], ["remote", null, null, null, null, null, null]);
      assert.deepEqual(await money(two.c), [80, 0]);
    });
    it("tells technicians who work only online that it is theirs to take now", async () => {
      const { r, c } = await handed();
      ok(await place(c, r.code));
      await prisma.staffMessage.deleteMany({ where: { target: r.id } });
      ok(await back(r));
      assert.ok(await prisma.staffMessage.count({ where: { target: r.id, kind: "request_new", userId: remoteOnly.userId } }));
    });

    it("against the customer's own cancel: one wins, no error, nothing held", async () => {
      for (let i = 0; i < 2; i++) {
        const { r, c } = await handed({ credits: 80 });
        ok(await place(c, r.code, HOME));
        // both reach the rows while another transaction holds them, so the order in which they lock decides
        let both!: Promise<{ status: number; body: { message?: string } }[]>;
        await prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM service_request WHERE id = ${r.id} FOR UPDATE`;
          both = Promise.all([post(c.agent, `/api/customer/requests/${r.code}/cancel`).then((x) => x), new Promise((d) => setTimeout(d, 150)).then(() => back(r))]);
          await new Promise((d) => setTimeout(d, 500));
        });
        const res = await both;
        assert.ok(res.every((x) => x.status === 200 || x.status === 409), JSON.stringify(res.map((x) => [x.status, x.body])));
        assert.deepEqual(await money(c), [80, 0]);
      }
    });

    it("not once somebody accepted it, not an ordinary in-person request, and not by a technician", async () => {
      const { r, c } = await handed();
      assert.equal((await back(r, t1.agent)).status, 403);
      ok(await place(c, r.code));
      await prisma.serviceRequest.updateMany({ where: { assigneeId: t2.userId }, data: { status: "cancelled" } });
      ok(await post(t2.agent, `/api/queue/${r.id}/claim`));
      assert.deepEqual(said(await back(r)), [409, "STATUS_CHANGED"]);
      const plain = await createRequest(app, { type: "onsite", category: "x x", description: "x", visitChoice: "office" }, await customerAgent(app));
      assert.deepEqual(said(await back(plain)), [409, "STATUS_CHANGED"]);
      assert.equal((await back({ id: "00000000-0000-4000-8000-000000000000" })).status, 404);
    });
  });

  describe("queue and times", () => {
    const free = (t: Tech) => prisma.serviceRequest.updateMany({ where: { assigneeId: t.userId }, data: { status: "cancelled" } });
    it("the queue shows the work and the neighbourhood, never who or where", async () => {
      const { r, c } = await handed({ credits: 80, body: { note: "زنگ بزن 09121234567", services: [{ id: await priceId(WINDOWS), count: 2 }] } });
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { customerName: "سارا کریمی" } });
      ok(await place(c, r.code, { ...HOME, note: "واحد ته راهرو", location: { lat: 35.7211, lng: 51.4022 } }));
      const q = ok(await t2.agent.get("/api/queue")).body as unknown as { waiting: Record<string, unknown>[] };
      const w = q.waiting.find((x) => x.id === r.id)!;
      assert.deepEqual([w.neighbourhood, w.visitChoice, w.handoverText, w.handoverNote, w.services], ["یوسف‌آباد", "visit", TEXT, "زنگ بزن •••", ["نصب ویندوز و درایورها × ۲"]]);
      assert.ok(w.preferredDate && w.preferredSlot);
      const all = JSON.stringify(q);
      for (const secret of ["سارا کریمی", c.phone, ADDRESS, "35.7211", "51.4022", "واحد ته راهرو"]) assert.ok(!all.includes(secret), secret);
      assert.ok(!JSON.stringify((await remoteOnly.agent.get("/api/queue")).body).includes(r.id));
      assert.deepEqual(said(await post(remoteOnly.agent, `/api/queue/${r.id}/claim`)), [403, "ONSITE_NOT_ALLOWED"]);
      // the first technician may take it again, and only then sees everything
      await free(t1);
      ok(await post(t1.agent, `/api/queue/${r.id}/claim`));
      const d = ok(await t1.agent.get(`/api/requests/${r.id}`)).body as unknown as Record<string, unknown>;
      assert.deepEqual([d.address, d.neighbourhood, d.choiceNote, d.handoverNote, d.customerName], [ADDRESS, "یوسف‌آباد", "واحد ته راهرو", "زنگ بزن 09121234567", "سارا کریمی"]);
      assert.ok(!("handedOverById" in d));
      // the job is over: no address, neighbourhood or customer's words for its technician
      ok(await post(t1.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "تمام" }));
      const over = ok(await t1.agent.get(`/api/requests/${r.id}`)).body as unknown as Record<string, unknown>;
      assert.deepEqual([over.address, over.neighbourhood, over.choiceNote], [null, null, null]);
    });

    it("an online request gets no home visit and no office time; an in-person one keeps its place", async () => {
      const at = new Date(Date.now() + 26 * 3_600_000).toISOString();
      const move = (r: { id: string }, body: Record<string, unknown>, t = t1) => post(t.agent, `/api/requests/${r.id}/move`, { to: "appointment_scheduled", appointmentAt: at, ...body });
      const { request: online } = await claimedRequest(app, t1);
      ok(await post(t1.agent, `/api/requests/${online.id}/move`, { to: "in_progress" }));
      for (const appointmentKind of ["office", "onsite"]) assert.deepEqual(said(await move(online, { appointmentKind })), [409, "HANDOVER_FIRST"]);
      const { r, c } = await handed({ credits: 80 });
      ok(await place(c, r.code, HOME));
      await free(t1);
      ok(await post(t1.agent, `/api/queue/${r.id}/claim`));
      assert.deepEqual(said(await move(r, { appointmentKind: "office" })), [409, "PLACE_FIXED"]);
      ok(await move(r, { publicNote: "می‌آیم" })); // from assigned
      let x = await row(r.id);
      assert.deepEqual([x.status, x.appointmentKind, x.publicNote], ["appointment_scheduled", "onsite", "می‌آیم"]);
      const later = new Date(Date.now() + 50 * 3_600_000).toISOString();
      ok(await move(r, { appointmentAt: later }));
      x = await row(r.id);
      assert.equal(x.appointmentAt?.toISOString(), later);
      assert.deepEqual(await money(c), [30, FEE]);
      await prisma.technicianProfile.update({ where: { userId: t1.userId }, data: { onSite: false } });
      try { assert.deepEqual(said(await move(r, {})), [403, "ONSITE_NOT_ALLOWED"]); }
      finally { await prisma.technicianProfile.update({ where: { userId: t1.userId }, data: { onSite: true } }); }
    });

    it("the technician is stopped: the request goes back to the in-person queue and the agreed visit stays held", async () => {
      const { r, c } = await handed({ credits: 80 });
      ok(await place(c, r.code, HOME));
      await free(t1);
      await claim(r.id, { kind: "technician", id: t1.userId, onSite: true });
      const sessions = await prisma.session.findMany({ where: { userId: t1.userId } });
      await prisma.$transaction((tx) => releaseHeldWork(tx, t1.userId, null, "suspended"));
      await prisma.session.createMany({ data: sessions });
      const x = await row(r.id);
      assert.deepEqual([x.status, x.type, x.assigneeId], ["new", "onsite", null]);
      assert.deepEqual(await money(c), [30, FEE]);
    });
  });
});
