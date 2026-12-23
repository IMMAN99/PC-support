import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { prisma, resetRequests } from "./helpers.js";
import { fresh, LOST, messages, REMIND, reservation, SAT, SUN, tehranAt } from "./reservation-helpers.js";
import { loseTime } from "../src/reservations/lost.js";
import { lostDue, sweepReservations } from "../src/reservations/sweep.js";
import { config } from "../src/config.js";

const FRI = "2026-12-25";

describe("the day before: reminder; a closed day nobody handled: the SMS goes by itself", () => {
  let server: Server, fail = false, cut = false;
  before(async () => { server = createServer((_q, s) => { if (cut) return void s.destroy(); s.writeHead(200, { "Content-Type": "application/json" }); s.end(JSON.stringify({ status: fail ? 0 : 1 })); }); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); });
  beforeEach(async () => { await resetRequests(); });
  after(async () => { await new Promise((r) => server.close(r)); await prisma.$disconnect(); });
  const reminders = async (phone: string | null) => (await messages(phone, REMIND)).map((m) => m.body);
  /** The provider refuses while `run` works. */
  const refusing = async (run: () => Promise<unknown>) => {
    const saved = { ...config.sms }, tpl = [config.smsReminderTemplate, config.smsCancelledTemplate];
    Object.assign(config.sms, { provider: "smsir", apiKey: "k", base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    Object.assign(config, { smsReminderTemplate: "1", smsCancelledTemplate: "2" }); fail = true;
    try { await run(); } finally { fail = false; Object.assign(config.sms, saved); Object.assign(config, { smsReminderTemplate: tpl[0], smsCancelledTemplate: tpl[1] }); }
  };

  it("when the message for a closed day is due", () => {
    const at = tehranAt(SAT, 10);
    for (const [closed, due] of [[tehranAt("2026-12-20", 12), tehranAt(FRI, 16)], [tehranAt(FRI, 15.5), tehranAt(FRI, 16.5)], [tehranAt(FRI, 18), tehranAt(FRI, 19)],
      // at night too, an hour after the closing (owner, 2026-12-23)
      [tehranAt(FRI, 20.5), tehranAt(FRI, 21.5)], [tehranAt(FRI, 22), tehranAt(FRI, 23)], [tehranAt(SAT, 3), tehranAt(SAT, 4)], [tehranAt(SAT, 9), tehranAt(SAT, 9)]])
      assert.equal(lostDue(at, closed).toISOString(), due.toISOString(), closed.toISOString());
    assert.equal(lostDue(tehranAt(SAT, 16), tehranAt(SAT, 9)).toISOString(), tehranAt(SAT, 10).toISOString()); // time to call first
  });
  it("the reminder goes between 16:00 and 20:00 on the day before, once", async () => {
    const r = await reservation(SAT, 9.5);
    for (const h of [15.95, 20.05]) await sweepReservations(tehranAt(FRI, h));
    await sweepReservations(tehranAt("2026-12-24", 17));
    assert.deepEqual(await reminders(r.customerPhone), []);
    await Promise.all([sweepReservations(tehranAt(FRI, 16)), sweepReservations(tehranAt(FRI, 16))]);
    await sweepReservations(tehranAt(FRI, 19));
    assert.deepEqual(await reminders(r.customerPhone), ["۱۴۰۵/۱۰/۰۵ ۰۹:۳۰"]);
  });
  it("a move to another day brings a new reminder, a move within the day doesn't", async () => {
    const r = await reservation(SAT, 10);
    await sweepReservations(tehranAt(FRI, 16));
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { appointmentAt: tehranAt(SAT, 15) } });
    await sweepReservations(tehranAt(FRI, 17));
    assert.equal((await reminders(r.customerPhone)).length, 1);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { appointmentAt: tehranAt(SUN, 15) } });
    await sweepReservations(tehranAt(SAT, 17));
    assert.equal((await reminders(r.customerPhone)).length, 2);
  });
  it("no reminder for a time agreed that same afternoon, a closed day, a home visit, a sample or a finished request", async () => {
    const late = await reservation(SAT, 10), early = await reservation(SAT, 12);
    const log = (target: string, h: number) => prisma.auditLog.create({ data: { action: "request.appointment_scheduled", target, createdAt: tehranAt(FRI, h) } });
    await log(late.id, 16.5); await log(early.id, 15);
    const others = [await reservation(SAT, 10, { closureAt: tehranAt(FRI, 16.9) }), await reservation(SAT, 10, { appointmentKind: "onsite", visitChoice: "visit" }),
      await reservation(SAT, 10, { isSample: true }), await reservation(SAT, 10, { status: "cancelled" })];
    await sweepReservations(tehranAt(FRI, 17));
    assert.deepEqual([(await reminders(late.customerPhone)).length, (await reminders(early.customerPhone)).length], [0, 1]);
    for (const o of others) assert.deepEqual(await reminders(o.customerPhone), []);
  });
  it("a reminder the provider refused is tried again", async () => {
    const r = await reservation(SAT, 10);
    await refusing(() => sweepReservations(tehranAt(FRI, 16)));
    assert.equal((await fresh(r.id)).remindedDay, null);
    await sweepReservations(tehranAt(FRI, 16.2));
    assert.equal((await reminders(r.customerPhone)).length, 1);
  });
  it("a provider that took the reminder but answered too late doesn't get it again", async () => {
    const r = await reservation(SAT, 10);
    cut = true;
    try { await refusing(() => sweepReservations(tehranAt(FRI, 16))); } finally { cut = false; }
    assert.equal((await fresh(r.id)).remindedDay?.toISOString().slice(0, 10), SAT);
  });
  it("a day that was closed before anybody marked its reservations: they are marked, not reminded", async () => {
    const r = await reservation(SAT, 10), open = await reservation(SAT, 9.5, { appointmentAt: tehranAt(SUN, 10) });
    await prisma.setting.upsert({ where: { key: "office.closed_days" }, create: { key: "office.closed_days", value: ["1405-10-05"], updatedBy: "test" }, update: { value: ["1405-10-05"] } });
    try { await sweepReservations(tehranAt(FRI, 16)); } finally { await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); }
    assert.deepEqual([(await fresh(r.id)).closureAt?.toISOString(), await reminders(r.customerPhone), (await fresh(open.id)).closureAt], [tehranAt(FRI, 16).toISOString(), [], null]);
  });
  it("a closing that changed since the timer looked is left for its next round", async () => {
    const r = await reservation(SAT, 10, { closureAt: tehranAt(FRI, 15) });
    assert.equal(await loseTime(r.id, "timer", null, { appointmentAt: r.appointmentAt!, closureAt: tehranAt(FRI, 10) }), false);
    assert.notEqual((await fresh(r.id)).appointmentAt, null);
  });
  it("a closed time nobody handled is cancelled when it is due, once; the others wait", async () => {
    const closureAt = tehranAt("2026-12-23", 12);
    const [due, later, past] = [await reservation(SAT, 10, { closureAt }), await reservation(SUN, 10, { closureAt }), await reservation("2026-12-24", 10, { closureAt })];
    await sweepReservations(tehranAt(FRI, 15.9));
    assert.notEqual((await fresh(due.id)).appointmentAt, null);
    await Promise.all([sweepReservations(tehranAt(FRI, 16)), sweepReservations(tehranAt(FRI, 16))]);
    assert.equal((await messages(due.customerPhone, LOST)).length, 1);
    assert.deepEqual([(await fresh(due.id)).appointmentAt, (await fresh(due.id)).lostSmsFailed], [null, false]);
    for (const o of [later, past]) assert.deepEqual([(await fresh(o.id)).appointmentAt !== null, (await messages(o.customerPhone, LOST)).length], [true, 0]);
  });
  it("a refused message marks the request for a call and the rest still go", async () => {
    const closureAt = tehranAt("2026-12-23", 12), none = await reservation(SAT, 10, { closureAt, customerPhone: null }), ok = await reservation(SAT, 11, { closureAt });
    assert.deepEqual(await sweepReservations(tehranAt(FRI, 16)), { reminded: 0, lost: 2 });
    assert.deepEqual([(await fresh(none.id)).lostSmsFailed, (await messages(ok.customerPhone, LOST)).length], [true, 1]);
    const r = await reservation(SAT, 12, { closureAt });
    await refusing(() => sweepReservations(tehranAt(FRI, 16)));
    assert.deepEqual([(await fresh(r.id)).appointmentAt, (await fresh(r.id)).lostSmsFailed], [null, true]);
  });
});
