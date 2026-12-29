import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, createRequest, customerAgent, makeApp, prisma, resetAll, resetRequests, signInFull } from "./helpers.js";
import { claimedRequest, post, type Tech, accept, refuse } from "./job-helpers.js";
import { giveLot, staff, VALID_SHEBA } from "./money-helpers.js";
import { fresh, reservation } from "./reservation-helpers.js";
import { releaseHeldWork } from "../src/applications/transitions.js";
import { cancelOpenRequestsOf } from "../src/retention/retention.js";
import { setClosedDays } from "../src/reservations/closing.js";
import { loseTime } from "../src/reservations/lost.js";
import { addDays, openDays, persianKey, tehranAt, tehranIso } from "../src/reservations/office-days.js";
import type { Kind } from "../src/staff-messages/kinds.js";
import { sweepStalled } from "../src/staff-messages/sms.js";

type P = { agent: Agent; id: string };
const HOUR = 3_600_000;

describe("who gets a message about what", () => {
  let app: INestApplication, md: P, ops: P, dispatcher: P, support: P, city: P, finance: P, billing: P, worker: P, t1: Tech, t2: Tech, senior: Tech;
  const names = new Map<string, string>();
  const [D1, D2] = openDays([], new Date()).filter((d) => d.slots.length === 2 && d.day > addDays(tehranIso(new Date()), 1)).map((d) => d.day);
  /** «name» of everybody with this kind of message about this target, sorted; a panel-only one ends in «~», an any-hour one in «!». */
  const got = async (kind: Kind, target: string) => (await prisma.staffMessage.findMany({ where: { kind, target } })).map((m) => names.get(m.userId)! + (m.sms ? "" : "~") + (m.rush ? "!" : "")).sort();
  const clear = () => prisma.staffMessage.deleteMany();
  const all = () => prisma.staffMessage.findMany({ select: { kind: true } }).then((r) => r.map((m) => m.kind).sort());
  const price = (requestId: string, technicianId: string, customerId: string, data: object = {}) => prisma.quote.create({ data: { requestId, kind: "job", customerId, technicianId, listCredits: 30, credits: 30, status: "sent", ...data } });
  before(async () => {
    app = await makeApp();
    await resetAll();
    const s = async (name: string, role: string) => { const p = await staff(app, `se-${name}@example.test`, [role]); names.set(p.id, name); return p; };
    md = await s("md", "md"); ops = await s("ops", "head_of_ops"); dispatcher = await s("dispatcher", "dispatcher"); support = await s("support", "support");
    city = await s("city", "city_lead"); finance = await s("finance", "finance_manager"); billing = await s("billing", "billing"); worker = await s("worker", "technician_work");
    const t = async (name: string, isSenior = false) => { const x = await approvedTechnician(app, md.agent, `se-${name}@example.test`, isSenior); names.set(x.userId, name); return x; };
    t1 = await t("t1"); t2 = await t("t2"); senior = await t("senior", true);
    await prisma.technicianProfile.update({ where: { userId: t2.userId }, data: { onSite: true, serviceArea: "تهران" } });
  });
  beforeEach(async () => { await resetRequests(); await prisma.technicianPresence.deleteMany(); await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); await clear(); });
  after(async () => { await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); await app.close(); });

  describe("the queue", () => {
    it("a new remote request: everyone who takes requests, not the managing director", async () => {
      const r = await createRequest(app);
      assert.deepEqual(await got("request_new", r.id), ["senior~", "t1~", "t2~", "worker~"]);
      assert.equal((await prisma.staffMessage.findFirstOrThrow()).code, r.code);
      assert.deepEqual(await all(), Array(4).fill("request_new"));
    });
    it("SMS only for the available ones seen in 12 hours, without an active job and under the debt limit", async () => {
      const present = (userId: string, hoursAgo: number, available = true) => prisma.technicianPresence.create({ data: { userId, available, lastSeenAt: new Date(Date.now() - hoursAgo * HOUR) } });
      await present(t1.userId, 11); await present(t2.userId, 13); await present(senior.userId, 1); await present(worker.id, 1, false);
      const busy = await prisma.serviceRequest.create({ data: { code: `B-${Date.now()}`, type: "remote", category: "x", description: "x", status: "in_progress", assigneeId: senior.userId } });
      assert.deepEqual(await got("request_new", (await createRequest(app)).id), ["senior~", "t1", "t2~", "worker~"]);
      await prisma.serviceRequest.delete({ where: { id: busy.id } });
      await prisma.techWalletEntry.create({ data: { technicianId: t1.userId, change: -2_000_001, reason: "direct_job_share" } });
      assert.deepEqual(await got("request_new", (await createRequest(app)).id), ["senior", "t1~", "t2~", "worker~"]);
      await prisma.techWalletEntry.create({ data: { technicianId: t1.userId, change: 2_000_001, reason: "repayment" } });
    });
    it("in person: only who works on site, and the city lead", async () => {
      const r = await createRequest(app, { type: "onsite", category: "نصب ویندوز", visitChoice: "office" });
      assert.deepEqual([await got("request_new", r.id), await got("onsite_waiting", r.id)], [["t2~", "worker~"], ["city"]]);
    });
    it("one person who leads the city and takes requests: the message that brings an SMS, once", async () => {
      await prisma.staffRoleGrant.create({ data: { userId: worker.id, role: "city_lead", grantedBy: "test", reason: "test" } });
      try {
        const send = () => createRequest(app, { type: "onsite", category: "نصب ویندوز", visitChoice: "office" });
        const r = await send();
        assert.deepEqual([await got("request_new", r.id), await got("onsite_waiting", r.id)], [["t2~"], ["city", "worker"]]);
        await prisma.technicianPresence.create({ data: { userId: worker.id, available: true, lastSeenAt: new Date() } });
        const s = await send();
        assert.deepEqual([await got("request_new", s.id), await got("onsite_waiting", s.id)], [["t2~"], ["city", "worker"]]);
      } finally { await prisma.staffRoleGrant.deleteMany({ where: { userId: worker.id, role: "city_lead" } }); }
    });
    it("giving a request back doesn't bring one's own old message back", async () => {
      const { request: r } = await claimedRequest(app, t1);
      await post(t1.agent, `/api/requests/${r.id}/release`).expect(200);
      assert.equal((await t1.agent.get("/api/messages")).body.unread, 0);
      assert.equal((await t2.agent.get("/api/messages")).body.unread, 1);
    });
    it("the only one who could take it gives it back: the managing director", async () => {
      const { request: r } = await claimedRequest(app, t1); await clear();
      await prisma.technicianApplication.updateMany({ where: { userId: { not: t1.userId } }, data: { status: "suspended" } });
      await prisma.staffRoleGrant.updateMany({ where: { userId: worker.id }, data: { role: "growth" } });
      try { await post(t1.agent, `/api/requests/${r.id}/release`).expect(200); assert.deepEqual(await got("request_new", r.id), ["md~"]); }
      finally {
        await prisma.technicianApplication.updateMany({ data: { status: "approved" } });
        await prisma.staffRoleGrant.updateMany({ where: { userId: worker.id }, data: { role: "technician_work" } });
      }
    });
    it("urgent: at any hour", async () => {
      const c = await customerAgent(app); await giveLot(c.userId, "purchase", 100, 7000);
      const r = await createRequest(app, { urgent: true }, c);
      assert.deepEqual(await got("request_new", r.id), ["senior~!", "t1~!", "t2~!", "worker~!"]);
    });
    it("released: the others again, not the one who gave it back; one message per person", async () => {
      const { request: r } = await claimedRequest(app, t1);
      await post(t1.agent, `/api/requests/${r.id}/release`).expect(200);
      assert.deepEqual(await got("request_new", r.id), ["senior~", "t1~", "t2~", "worker~"]);
      assert.deepEqual((await prisma.staffMessage.findMany({ where: { userId: t1.userId } })).length, 1, "only the first one, from before the claim");
      await clear();
      await post(t1.agent, `/api/queue/${r.id}/claim`).expect(200);
      assert.deepEqual(await all(), [], "a claim is nobody else's news");
      await post(t1.agent, `/api/requests/${r.id}/release`).expect(200);
      assert.deepEqual(await got("request_new", r.id), ["senior~", "t2~", "worker~"]);
    });
    it("taken away by staff: its technician hears that, the others that it waits", async () => {
      const { request: r } = await claimedRequest(app, t1); await clear();
      await post(ops.agent, `/api/admin/requests/${r.id}/unassign`).expect(200);
      assert.deepEqual([await got("taken_away", r.id), await got("request_new", r.id)], [["t1"], ["senior~", "t2~", "worker~"]]);
    });
    it("passed on: seniors only", async () => {
      const { request: r } = await claimedRequest(app, t1); await clear();
      await post(t1.agent, `/api/requests/${r.id}/move`, { to: "escalated", note: "سخت است" }).expect(200);
      assert.deepEqual([await got("request_new", r.id), await got("taken_away", r.id)], [["senior~", "worker~"], []]);
    });
    it("the work of a stopped technician goes back to the queue", async () => {
      const { request: r } = await claimedRequest(app, t1); await clear();
      const a = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: t1.userId } });
      await post(md.agent, `/api/admin/applications/${a.id}/suspend`, { reason: "آزمایش" }).expect(200);
      assert.deepEqual(await got("request_new", r.id), ["senior~", "t2~", "worker~"]);
      await prisma.technicianApplication.update({ where: { userId: t1.userId }, data: { status: "approved" } });
      t1 = { ...t1, agent: (await signInFull(app, "se-t1@example.test")).agent }; // stopping ended the sessions
    });
    it("nobody to take it: the managing director", async () => {
      await prisma.technicianApplication.updateMany({ data: { status: "suspended" } });
      await prisma.staffRoleGrant.updateMany({ where: { userId: worker.id }, data: { role: "growth" } });
      try { assert.deepEqual(await got("request_new", (await createRequest(app)).id), ["md~"]); }
      finally {
        await prisma.technicianApplication.updateMany({ data: { status: "approved" } });
        await prisma.staffRoleGrant.updateMany({ where: { userId: worker.id }, data: { role: "technician_work" } });
      }
    });
    it("ten minutes without anybody: head of operations and dispatcher, once", async () => {
      const r = await createRequest(app), old = await createRequest(app), sample = await createRequest(app); await clear();
      const now = Date.now(), entered = (id: string, min: number) => prisma.requestEvent.updateMany({ where: { requestId: id }, data: { createdAt: new Date(now - min * 60_000) } });
      await entered(r.id, 9); await entered(old.id, 25 * 60); await entered(sample.id, 30);
      await prisma.serviceRequest.update({ where: { id: sample.id }, data: { isSample: true } });
      assert.equal(await sweepStalled(new Date(now)), 0);
      assert.equal(await sweepStalled(new Date(now + 2 * 60_000)), 1);
      assert.deepEqual(await got("request_stalled", r.id), ["dispatcher", "ops"]);
      assert.equal(await sweepStalled(new Date(now + 60 * 60_000)), 0);
      assert.deepEqual(await all(), ["request_stalled", "request_stalled"]);
    });
  });

  describe("a technician's own jobs", () => {
    it("assigned, moved to another one, closed and cancelled by staff", async () => {
      const r = await createRequest(app); await clear();
      await post(dispatcher.agent, `/api/admin/requests/${r.id}/assign`, { technicianId: t2.userId }).expect(200);
      assert.deepEqual([await got("assigned", r.id), await all()], [["t2"], ["assigned"]]);
      await clear();
      await post(ops.agent, `/api/admin/requests/${r.id}/unassign`).expect(200);
      assert.deepEqual(await got("taken_away", r.id), ["t2"]);
      await post(dispatcher.agent, `/api/admin/requests/${r.id}/assign`, { technicianId: t2.userId }).expect(200);
      assert.deepEqual(await got("taken_away", r.id), [], "it is theirs again");
      await clear();
      await post(ops.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "لغو شد" }).expect(200);
      assert.deepEqual([await got("taken_away", r.id), await all()], [["t2"], ["taken_away"]]);
      const visit = await reservation(D1, 11, { visitChoice: "visit", appointmentKind: "onsite", assigneeId: t2.userId });
      await clear();
      await post(city.agent, `/api/admin/onsite/${visit.id}/swap`, { technicianId: worker.id }).expect(200);
      assert.deepEqual([await got("assigned", visit.id), await got("taken_away", visit.id)], [["worker"], ["t2"]]);
    });
    it("a time set, moved or cancelled by someone else; not their own", async () => {
      const r = await reservation(D1, 11, { assigneeId: t2.userId });
      await post(support.agent, `/api/admin/reservations/${r.id}/time`, { at: tehranAt(D2, 11).toISOString() }).expect(200);
      assert.deepEqual([await got("visit_changed", r.id), await all()], [["t2"], ["visit_changed"]]);
      await clear();
      await setClosedDays([persianKey(D2)], md.id); await clear();
      assert.equal(await loseTime(r.id, "timer", null), true);
      assert.deepEqual(await got("visit_changed", r.id), ["t2"]);
      const { request: own } = await claimedRequest(app, t2, { type: "onsite" }); await clear(); // a time belongs to an in-person request (services part 3)
      await post(t2.agent, `/api/requests/${own.id}/move`, { to: "in_progress" }).expect(200);
      await post(t2.agent, `/api/requests/${own.id}/move`, { to: "appointment_scheduled", appointmentKind: "office", appointmentAt: tehranAt(D1, 11).toISOString() }).expect(200);
      assert.deepEqual(await all(), []);
    });
    it("the customer's answers: price, note, dispute", async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1, { credits: 200 }); await clear();
      const a = await price(r.id, t1.userId, c.userId), url = `/api/customer/requests/${r.code}`;
      assert.equal((await refuse(c, r.code, a.id)).status, 200);
      assert.deepEqual([await got("price_refused", r.id), await all()], [["t1"], ["price_refused"]]);
      assert.equal((await refuse(c, r.code, a.id)).status, 409);
      assert.equal((await all()).length, 1);
      const b = await price(r.id, t1.userId, c.userId); await clear();
      assert.equal((await accept(c, r.code, b.id)).status, 200);
      assert.deepEqual([await got("price_accepted", r.id), await all()], [["t1"], ["price_accepted"]]);
      await clear();
      await post(c.agent, `${url}/notes`, { body: "سلام" }).expect(201);
      assert.deepEqual([await got("customer_note", r.id), await all()], [["t1"], ["customer_note"]]);
      await prisma.quote.update({ where: { id: b.id }, data: { status: "done", doneAt: new Date() } }); await clear();
      const d = await post(c.agent, `${url}/quotes/${b.id}/dispute`, { reason: "درست نشد" }).expect(201);
      assert.deepEqual([await got("disputed", r.id), await got("dispute_decide", d.body.id), (await all()).length], [["t1"], ["finance"], 2]);
    });
    it("a price not taken because the credit is too low leaves no message", async () => {
      const { request: r, customer: c } = await claimedRequest(app, t1); await clear();
      const a = await price(r.id, t1.userId, c.userId);
      assert.equal((await accept(c, r.code, a.id)).status, 409);
      assert.deepEqual(await all(), []);
    });
    it("the customer cancels, chooses another day, or deletes the account", async () => {
      const c = await customerAgent(app);
      const r = await reservation(D1, 11, { assigneeId: t2.userId, customerId: c.userId });
      await post(c.agent, `/api/customer/requests/${r.code}/day`, { day: D2, slot: 0 }).expect(200);
      assert.deepEqual([await got("visit_changed", r.id), await got("day_chosen", r.id), (await all()).length], [["t2"], ["support"], 2]);
      await clear();
      await post(c.agent, `/api/customer/requests/${r.code}/cancel`).expect(200);
      assert.deepEqual([await got("customer_cancelled", r.id), await all()], [["t2"], ["customer_cancelled"]]);
      const open = await reservation(D1, 12, { assigneeId: t2.userId, customerId: c.userId }); await clear();
      await prisma.$transaction((tx) => cancelOpenRequestsOf(tx, c.userId, "customer", new Date()));
      assert.deepEqual([await got("customer_cancelled", open.id), await all()], [["t2"], ["customer_cancelled"]]);
      // no technician and no confirmed time yet: nothing for customer service to do
      const wish = await reservation(D1, 11, { status: "new", appointmentKind: null, appointmentAt: null, preferredDay: new Date(D1), customerId: c.userId }); await clear();
      await post(c.agent, `/api/customer/requests/${wish.code}/day`, { day: D2, slot: 0 }).expect(200);
      assert.deepEqual(await all(), []);
    });
  });

  describe("the office", () => {
    const close = (days: string[]) => setClosedDays(days.map(persianKey), md.id);
    it("a closed day: customer service once with the count, at any hour; the same closing again: nothing", async () => {
      await reservation(D1, 10); await reservation(D1, 11); await reservation(D1, 12); await reservation(D2, 12);
      await close([D1]);
      assert.deepEqual([await got("office_closed", D1), await all()], [["support!"], ["office_closed"]]);
      assert.equal((await prisma.staffMessage.findFirstOrThrow()).count, 3);
      await prisma.staffMessage.updateMany({ data: { readAt: new Date() } });
      await close([D1]);
      assert.ok((await prisma.staffMessage.findFirstOrThrow()).readAt);
      await close([]);
      assert.deepEqual(await got("office_opened", D1), ["support!"]);
    });
    it("closed and opened before anybody noticed: no message at all", async () => {
      await reservation(D1, 10);
      await close([D1]); await close([]);
      assert.deepEqual(await all(), []);
      await close([]);
      assert.deepEqual(await all(), []);
    });
    it("closed, opened and closed again: only the last one stays", async () => {
      await reservation(D1, 10);
      await close([D1]); await prisma.staffMessage.updateMany({ data: { readAt: new Date() } });
      await close([]); await close([D1]);
      assert.deepEqual(await all(), ["office_closed"]);
    });
    it("a stopped technician's reservation on a closed day: customer service still has to call", async () => {
      const r = await reservation(D1, 11, { assigneeId: t2.userId });
      await close([D1]); await clear();
      await prisma.$transaction((tx) => releaseHeldWork(tx, t2.userId, md.id, "suspended"));
      assert.deepEqual(await got("lost_sms_failed", r.id), ["support"]);
      t2 = { ...t2, agent: (await signInFull(app, "se-t2@example.test")).agent };
    });
    it("only a part opened again: still closed for the others, so no «opened»", async () => {
      await reservation(D1, 11); await reservation(D1, 16);
      await setClosedDays([persianKey(D1)], md.id);
      await prisma.staffMessage.updateMany({ data: { readAt: new Date() } });
      await setClosedDays([`${persianKey(D1)}T15:00`], md.id);
      assert.deepEqual(await all(), ["office_closed"]);
      await prisma.serviceRequest.updateMany({ where: { closureAt: { not: null } }, data: { appointmentAt: null, closureAt: null } });
      await setClosedDays([], md.id);
      assert.deepEqual(await all(), ["office_closed"], "nobody was left to go back to");
    });
    it("a cancellation SMS that failed", async () => {
      const r = await reservation(D1, 11, { customerPhone: null }), ok = await reservation(D1, 12);
      await close([D1]); await clear();
      await loseTime(ok.id, "timer", null); await loseTime(r.id, "timer", null);
      assert.deepEqual([await got("lost_sms_failed", r.id), await all()], [["support"], ["lost_sms_failed"]]);
      assert.equal((await fresh(r.id)).lostSmsFailed, true);
    });
  });

  describe("money and leave", () => {
    it("a cash-out: billing prepares, finance approves, billing pays; above the limit the managing director approves", async () => {
      const c = await customerAgent(app); await giveLot(c.userId, "refund", 2000, 7000);
      const ask = async (credits: number) => (await post(c.agent, "/api/customer/cashouts", { credits, sheba: VALID_SHEBA, holderName: "سارا احمدی" }).expect(201)).body.id as string;
      const id = await ask(100);
      assert.deepEqual([await got("cashout_prepare", id), await all()], [["billing"], ["cashout_prepare"]]);
      await post(billing.agent, `/api/admin/cashouts/${id}/prepare`).expect(200);
      assert.deepEqual(await got("cashout_approve", id), ["finance"]);
      await post(finance.agent, `/api/admin/cashouts/${id}/approve`).expect(200);
      assert.deepEqual(await got("cashout_pay", id), ["billing"]);
      await post(billing.agent, `/api/admin/cashouts/${id}/paid`, { bankRef: "12345" }).expect(200);
      const big = await ask(1000);
      await post(billing.agent, `/api/admin/cashouts/${big}/prepare`).expect(200);
      assert.deepEqual(await got("cashout_approve", big), ["md"]);
      await prisma.cashout.deleteMany();
    });
    it("a technician's withdrawal takes the same way", async () => {
      await prisma.user.update({ where: { id: t2.userId }, data: { payoutSheba: VALID_SHEBA, payoutShebaHolder: "علی", payoutShebaChangedAt: new Date("2026-01-01") } });
      await prisma.techWalletEntry.create({ data: { technicianId: t2.userId, change: 600_000, reason: "repayment" } });
      const p = (await post(t2.agent, "/api/technician/wallet/withdrawals", { amountToman: 600_000 }).expect(201)).body as { id: string };
      assert.deepEqual([await got("payout_prepare", p.id), await all()], [["billing"], ["payout_prepare"]]);
      await post(billing.agent, `/api/admin/payouts/${p.id}/prepare`).expect(200);
      await post(finance.agent, `/api/admin/payouts/${p.id}/approve`).expect(200);
      assert.deepEqual([await got("payout_approve", p.id), await got("payout_pay", p.id), (await all()).length], [["finance"], ["billing"], 3]);
      await prisma.techPayout.deleteMany();
    });
    it("a credit correction: finance, or the managing director above the 30-day limit; never the one who prepared it", async () => {
      const c = await customerAgent(app);
      const prepare = async (a: P, credits: number) => (await post(a.agent, "/api/admin/adjustments", { userId: c.userId, kind: "goodwill", credits, reason: "دلجویی" }).expect(201)).body.id as string;
      const one = await prepare(billing, 30);
      assert.deepEqual([await got("adjustment_approve", one), await all()], [["finance"], ["adjustment_approve"]]);
      await post(finance.agent, `/api/admin/adjustments/${one}/approve`).expect(200);
      assert.deepEqual(await got("adjustment_approve", await prepare(billing, 30)), ["md"]);
    });
    it("leave and its early end: head of operations", async () => {
      const l = (await post(t1.agent, "/api/technician/leave", { hours: 2, startsAt: new Date(Date.now() + HOUR).toISOString() }).expect(201)).body.id as string;
      assert.deepEqual([await got("leave_asked", l), await all()], [["ops"], ["leave_asked"]]);
      await prisma.leaveRequest.update({ where: { id: l }, data: { status: "approved", startsAt: new Date(Date.now() - 60_000) } }); await clear();
      await post(t1.agent, `/api/technician/leave/${l}/end-request`).expect(204);
      assert.deepEqual(await got("leave_asked", l), ["ops"]);
    });
  });
});
