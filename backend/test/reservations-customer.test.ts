import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, customerAgent, makeApp, ORIGIN, prisma, REMOTE_REQUEST, request, resetAll, resetRequests, withHumanCheck } from "./helpers.js";
import { jobCast, post, type Tech } from "./job-helpers.js";
import { fresh, reservation } from "./reservation-helpers.js";
import { setClosedDays } from "../src/reservations/closing.js";
import { addDays, dayLabel, openDays, persianKey, tehranAt, tehranIso } from "../src/reservations/office-days.js";
import { loseTime } from "../src/reservations/lost.js";
import { scheduleVisit } from "../src/requests/moves.js";

describe("a customer's own office reservation", () => {
  let app: INestApplication, t1: Tech, md: { agent: Agent; id: string }, me: Awaited<ReturnType<typeof customerAgent>>, other: typeof me;
  const today = tehranIso(new Date());
  const [D1, D2] = openDays([], new Date()).filter((d) => d.slots.length === 2 && d.day > addDays(today, 1)).map((d) => d.day);
  const mine = (day = D1, data: Record<string, unknown> = {}) => reservation(day, 11, { assigneeId: t1.userId, customerId: me.userId, customerPhone: me.phone, ...data });
  const change = (code: string, day: unknown = D2, slot: unknown = 1, a = me.agent) => post(a, `/api/customer/requests/${code}/day`, { day, slot });
  const says = async (p: ReturnType<typeof change>) => { const r = await p; return r.status === 200 ? 200 : r.body.message; };
  const detail = async (code: string) => (await me.agent.get(`/api/customer/requests/${code}`)).body;
  before(async () => { app = await makeApp(); await resetAll(); ({ md, t1 } = await jobCast(app, "rcu")); me = await customerAgent(app); other = await customerAgent(app); });
  beforeEach(async () => { await resetRequests(); await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); });
  after(async () => { await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); await app.close(); });

  it("the open days are public and follow what the owner closes", async () => {
    const days = async () => (await request(app.getHttpServer()).get("/api/office-days")).body.days as { day: string; slots: number[] }[];
    assert.deepEqual((await days()).find((d) => d.day === D1), { day: D1, slots: [0, 1] });
    await setClosedDays([persianKey(D1), `${persianKey(D2)}T15:00`], md.id);
    assert.deepEqual([(await days()).find((d) => d.day === D1), (await days()).find((d) => d.day === D2)], [undefined, { day: D2, slots: [0] }]);
  });
  it("booking keeps the real day; a closed day or slot is refused; an old page without the day still books", async () => {
    const book = (b: Record<string, unknown>) => withHumanCheck(me.agent.post("/api/requests")).set("Origin", ORIGIN).send({ ...REMOTE_REQUEST, type: "onsite", visitChoice: "office", preferredSlot: "۱۴:۰۰ الی ۱۷:۰۰", ...b });
    const ok = await book({ preferredDay: D1, preferredDate: "هر چه" });
    assert.equal(ok.status, 201);
    const r = await prisma.serviceRequest.findUniqueOrThrow({ where: { code: ok.body.code } });
    assert.deepEqual([r.preferredDay!.toISOString().slice(0, 10), r.preferredDate, r.preferredSlot], [D1, dayLabel(D1), "۱۴:۰۰ الی ۱۷:۰۰"]);
    await setClosedDays([`${persianKey(D1)}T15:00`], md.id);
    const bad = async (b: Record<string, unknown>) => { const x = await book(b); return [x.status, x.body.message]; };
    assert.deepEqual(await bad({ preferredDay: D1 }), [409, "DAY_CLOSED"]);
    assert.deepEqual(await bad({ preferredDay: addDays(today, -1) }), [409, "DAY_CLOSED"]);
    assert.deepEqual(await bad({ preferredDay: "1405-10-05x" }), [400, "INVALID_DAY"]);
    const old = await book({ preferredDate: "شنبه ۵ دی" });
    assert.equal(old.status, 201);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { code: old.body.code } })).preferredDay, null);
  });
  it("another day: the old time goes, staff confirm the new one, at most 3 times", async () => {
    const r = await mine();
    assert.deepEqual([(await detail(r.code)).canChangeDay, (await detail(r.code)).canCancel], [true, true]);
    assert.equal(await says(change(r.code)), 200);
    const now = await fresh(r.id);
    assert.deepEqual([now.appointmentAt, now.preferredDay!.toISOString().slice(0, 10), now.preferredDate, now.preferredSlot, now.customerMoves, now.status], [null, D2, dayLabel(D2), "۱۴:۰۰ الی ۱۷:۰۰", 1, "appointment_scheduled"]);
    assert.equal((await detail(r.code)).appointment, null);
    assert.deepEqual([await says(change(r.code, D1)), await says(change(r.code, D2)), await says(change(r.code, D1))], [200, 200, "TOO_MANY_CHANGES"]);
    assert.equal((await detail(r.code)).canChangeDay, false);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "customer.day_changed", target: r.id, actorId: me.userId } }));
  });
  it("after the office cancelled the time a new choice isn't counted, and the reason is shown until then", async () => {
    const r = await mine(D1, { appointmentAt: null, lostDay: new Date(D1), lostSmsFailed: true, customerMoves: 3 });
    assert.deepEqual([(await detail(r.code)).lostDay, (await detail(r.code)).canChangeDay], [D1, true]);
    assert.equal(await says(change(r.code)), 200);
    const now = await fresh(r.id);
    assert.deepEqual([now.customerMoves, now.lostDay, now.lostSmsFailed], [3, null, false]);
  });
  it("the history says that the office cancelled the time, without the staff's own notes", async () => {
    const r = await mine(D1, { closureAt: new Date() });
    await loseTime(r.id, "staff", md.id);
    await prisma.requestEvent.create({ data: { requestId: r.id, toStatus: "appointment_scheduled", note: "یادداشت داخلی" } });
    const events = (await detail(r.code)).events as { timeLost?: boolean; note: string | null }[];
    assert.deepEqual(events.map((e) => [e.timeLost, e.note]), [[true, null], [false, null]]);
  });
  it("the list knows which reservation has no time, and a finished request doesn't ask for a new day", async () => {
    const [a, b, c] = [await mine(), await mine(D1, { appointmentAt: null, lostDay: new Date(D1) }), await mine(D1, { appointmentAt: null, lostDay: new Date(D1), status: "cancelled" })];
    const rows = (await me.agent.get("/api/customer/requests")).body as { code: string; hasTime: boolean }[];
    assert.deepEqual([a, b].map((r) => rows.find((x) => x.code === r.code)!.hasTime), [true, false]);
    assert.deepEqual([(await detail(b.code)).lostDay, (await detail(c.code)).lostDay], [D1, null]);
  });
  it("tracking shows a cancelled time without a name or number", async () => {
    const r = await mine(D1, { code: "PC-LST234", appointmentAt: null, lostDay: new Date(D1) });
    const t = await withHumanCheck(request(app.getHttpServer()).post("/api/requests/track")).set("Origin", ORIGIN).send({ code: r.code, last4: me.phone.slice(-4) });
    assert.deepEqual([t.status, t.body.appointment, t.body.lostDay], [200, null, D1]);
    assert.ok(!JSON.stringify(t.body).includes(me.phone) && !JSON.stringify(t.body).includes("سارا"));
  });
  it("refused: on the day itself, a closed day, a home visit, a finished request, somebody else's, a wrong slot", async () => {
    const r = await mine(), sameDay = await mine(today, { appointmentAt: tehranAt(today, 23.99) });
    assert.equal(await says(change(sameDay.code)), "TOO_LATE");
    assert.deepEqual([(await detail(sameDay.code)).canChangeDay, (await detail(sameDay.code)).canCancel], [false, false]);
    const tomorrow = await mine(addDays(today, 1), { appointmentAt: tehranAt(addDays(today, 1), 0.1) });
    assert.equal(await says(change(tomorrow.code)), 200);
    await setClosedDays([persianKey(D2)], md.id);
    assert.equal(await says(change(r.code)), "DAY_CLOSED");
    assert.equal(await says(change((await mine(D1, { visitChoice: "visit", appointmentKind: "onsite" })).code, D1)), "NOT_OFFICE_RESERVATION");
    assert.equal(await says(change((await mine(D1, { status: "resolved" })).code, D1)), "NOT_OFFICE_RESERVATION");
    assert.equal((await change(r.code, D1, 0, other.agent)).status, 404);
    assert.deepEqual([await says(change(r.code, D1, 5)), await says(change(r.code, 7))], ["INVALID_DAY", "INVALID_DAY"]);
    assert.deepEqual((await fresh(r.id)).appointmentAt, tehranAt(D1, 11));
  });
  it("cancel until the day before; not on the day, not a home visit, and not alone once a price is accepted", async () => {
    const cancel = (code: string) => says(post(me.agent, `/api/customer/requests/${code}/cancel`));
    const r = await mine(), q = await prisma.quote.create({ data: { requestId: r.id, technicianId: t1.userId, kind: "job", listCredits: 30, credits: 30, status: "accepted" } });
    assert.deepEqual([await cancel(r.code), (await detail(r.code)).canCancel, (await fresh(r.id)).status], ["PRICE_HELD", false, "appointment_scheduled"]);
    await prisma.quote.update({ where: { id: q.id }, data: { status: "sent" } });
    assert.equal(await cancel(r.code), 200);
    assert.deepEqual([(await fresh(r.id)).status, (await prisma.quote.findUniqueOrThrow({ where: { id: q.id } })).status], ["cancelled", "cancelled"]);
    for (const x of [await mine(today, { appointmentAt: tehranAt(today, 23.99) }), await mine(D1, { visitChoice: "visit", appointmentKind: "onsite" }), await mine(D1, { status: "in_progress" })])
      assert.equal(await cancel(x.code), "NOT_CANCELLABLE");
    assert.equal(await cancel((await mine(D1, { appointmentAt: null, lostDay: new Date(D1) })).code), 200);
  });
  it("a change and staff's new time at the same moment never mix", async () => {
    for (let i = 0; i < 20; i++) {
      await resetRequests();
      const r = await mine();
      const [a, b] = await Promise.all([change(r.code), scheduleVisit(r.id, tehranAt(D1, 15).toISOString(), undefined, md.id).then(() => true, () => false)]);
      const now = await fresh(r.id);
      // whoever came second saw the first one's result, or was refused; never a mix of both
      assert.ok(a.status === 200 || b);
      if (now.appointmentAt) assert.deepEqual([b, now.appointmentAt], [true, tehranAt(D1, 15)]);
      else assert.deepEqual([a.status, now.preferredDay?.toISOString().slice(0, 10), now.customerMoves], [200, D2, 1]);
    }
  });
});
