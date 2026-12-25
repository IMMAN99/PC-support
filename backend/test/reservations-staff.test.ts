import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { releaseHeldWork } from "../src/applications/transitions.js";
import { type Agent, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { jobCast, post, type Tech } from "./job-helpers.js";
import { staff } from "./money-helpers.js";
import { fresh, LOST, messages, reservation } from "./reservation-helpers.js";
import { setClosedDays } from "../src/reservations/closing.js";
import { loseTime } from "../src/reservations/lost.js";
import { addDays, openDays, persianKey, tehranAt, tehranIso } from "../src/reservations/office-days.js";
import { scheduleVisit } from "../src/requests/moves.js";
import { config } from "../src/config.js";

describe("customer service moves reservations of a closed day", () => {
  let app: INestApplication, t1: Tech, t2: Tech, support: { agent: Agent; id: string }, ops: { agent: Agent; id: string }, md: { agent: Agent; id: string };
  let city: { agent: Agent; id: string }, billing: { agent: Agent; id: string };
  // two working days, at least two days away, whatever today is
  const [D1, D2] = openDays([], new Date()).filter((d) => d.slots.length === 2 && d.day > addDays(tehranIso(new Date()), 1)).map((d) => d.day);
  /** A working day far enough ahead that nobody has to call yet, whatever today is. */
  const FAR = openDays([], new Date()).filter((d) => d.slots.length === 2).at(-1)!.day;
  const close = (...days: string[]) => setClosedDays(days.map(persianKey), md.id);
  const time = (a: Agent, id: string, at: Date) => post(a, `/api/admin/reservations/${id}/time`, { at: at.toISOString() });
  const noAnswer = (a: Agent, id: string) => post(a, `/api/admin/reservations/${id}/no-answer`);
  const list = async () => (await support.agent.get("/api/admin/reservations")).body as Record<"closed" | "waiting" | "home", { id: string; lostSmsFailed: boolean; byCustomer: boolean }[]>;
  const ids = async (k: "closed" | "waiting" | "home") => (await list())[k].map((r) => r.id);
  before(async () => {
    app = await makeApp();
    await resetAll();
    ({ md, billing, t1, t2 } = await jobCast(app, "rs"));
    support = await staff(app, "rs-support@example.test", ["support"]);
    ops = await staff(app, "rs-ops@example.test", ["head_of_ops"]);
    city = await staff(app, "rs-city@example.test", ["city_lead"]);
  });
  beforeEach(async () => { await resetRequests(); await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); });
  after(async () => { await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); await app.close(); });

  it("customer service, head of operations and the MD may; others may not", async () => {
    const codes = await Promise.all([support, ops, md, city, billing].map(async (p) => (await p.agent.get("/api/admin/reservations")).status));
    assert.deepEqual([...codes, (await t1.agent.get("/api/admin/reservations")).status], [200, 200, 200, 403, 403, 403]);
    const r = await reservation(D1, 11, { assigneeId: t1.userId });
    assert.deepEqual([(await time(city.agent, r.id, tehranAt(D2, 11))).status, (await noAnswer(billing.agent, r.id)).status], [403, 403]);
  });
  it("the list: closed times, waiting for a time, home visits of a closed day", async () => {
    const closed = await reservation(D1, 11, { assigneeId: t1.userId }), open = await reservation(D2, 11, { assigneeId: t1.userId });
    const home = await reservation(D1, 15, { visitChoice: "visit", appointmentKind: "onsite", assigneeId: t2.userId });
    const wish = (day: string | null, data = {}) => reservation(D1, 11, { status: "new", appointmentKind: null, appointmentAt: null, preferredDay: day && new Date(day), preferredSlot: "۱۰:۰۰ الی ۱۳:۰۰", ...data });
    const next = openDays([], new Date()).find((d) => d.day > tehranIso(new Date()))!.day;
    const [soon, onClosed, later, none, finished, homeWish] = [await wish(next), await wish(D1), await wish(FAR), await wish(null), await wish(next, { status: "cancelled" }), await wish(next, { visitChoice: "visit" })];
    const picked = await reservation(D1, 11, { appointmentAt: null, preferredDay: new Date(FAR) });
    await close(D1);
    assert.deepEqual([await ids("closed"), await ids("home")], [[closed.id], [home.id]]);
    const waiting = await list().then((l) => l.waiting), has = (id: string) => waiting.some((r) => r.id === id);
    assert.deepEqual([soon, onClosed, picked, later, none, finished, homeWish, open].map((r) => has(r.id)), [true, true, true, false, false, false, false, false]);
    assert.equal(waiting.find((r) => r.id === picked.id)!.byCustomer, true);
    assert.ok(!JSON.stringify(await list()).includes(closed.customerPhone!), "the number needs its own recorded request");
  });
  it("a new time clears the mark and sends nothing; a closed time, a clash and a request without a technician are refused", async () => {
    const r = await reservation(D1, 11, { assigneeId: t1.userId }), bare = await reservation(D1, 12);
    await reservation(D2, 15, { assigneeId: t1.userId });
    await close(D1);
    const codes = async (p: ReturnType<typeof time>) => { const x = await p; return [x.status, x.body.message]; };
    assert.deepEqual(await codes(time(support.agent, r.id, tehranAt(D1, 15))), [409, "DAY_CLOSED"]);
    assert.deepEqual(await codes(time(support.agent, r.id, tehranAt(D2, 14))), [409, "VISIT_CLASH"]);
    assert.deepEqual(await codes(time(support.agent, bare.id, tehranAt(D2, 11))), [409, "NOT_SCHEDULABLE"]);
    assert.equal((await time(support.agent, r.id, tehranAt(D2, 11))).status, 200);
    const now = await fresh(r.id);
    assert.deepEqual([now.appointmentAt, now.closureAt, now.status, now.assigneeId], [tehranAt(D2, 11), null, "appointment_scheduled", t1.userId]);
    assert.equal((await messages(r.customerPhone, LOST)).length, 0);
    assert.ok(await prisma.auditLog.findFirst({ where: { target: r.id, actorId: support.id, action: "request.visit_rescheduled" } }));
  });
  it("home visits and finished requests are not theirs to move; a remote job with an office time is", async () => {
    const home = await reservation(D1, 11, { visitChoice: "visit", appointmentKind: "onsite", assigneeId: t1.userId }), done = await reservation(D1, 11, { status: "resolved", assigneeId: t1.userId });
    for (const r of [home, done]) assert.deepEqual([(await time(support.agent, r.id, tehranAt(D2, 11))).body.message, (await noAnswer(support.agent, r.id)).body.message], ["NOT_OFFICE_RESERVATION", "NOT_OFFICE_RESERVATION"]);
    const remote = await reservation(D1, 11, { type: "remote", visitChoice: null, assigneeId: t2.userId });
    assert.equal((await time(support.agent, remote.id, tehranAt(D2, 11))).status, 200);
    assert.equal((await fresh(remote.id)).appointmentKind, "office");
  });
  it("nobody else can set an office time inside a closed time either; a home visit still can be", async () => {
    await setClosedDays([`${persianKey(D1)}T14:00`], md.id);
    const office = await reservation(D2, 11, { status: "assigned", appointmentKind: null, appointmentAt: null, assigneeId: t1.userId });
    const code = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
    assert.equal(await code(scheduleVisit(office.id, tehranAt(D1, 14).toISOString(), undefined, md.id)), "DAY_CLOSED");
    assert.equal(await code(scheduleVisit(office.id, tehranAt(D1, 13).toISOString(), undefined, md.id)), "ok");
    const home = await reservation(D2, 11, { status: "assigned", visitChoice: "visit", appointmentKind: null, appointmentAt: null, assigneeId: t2.userId,
      quotes: { create: { kind: "visit_fee", listCredits: 50, credits: 50, status: "accepted" } } });
    assert.equal(await code(scheduleVisit(home.id, tehranAt(D1, 15).toISOString(), undefined, md.id)), "ok");
  });
  it("no answer: one SMS, the time is gone, everything else stays", async () => {
    const r = await reservation(D1, 11, { status: "in_progress", appointmentKind: null, appointmentAt: null, assigneeId: t1.userId });
    const q = await prisma.quote.create({ data: { requestId: r.id, technicianId: t1.userId, kind: "job", listCredits: 90, credits: 90, status: "accepted" } });
    await scheduleVisit(r.id, tehranAt(D1, 11).toISOString(), undefined, md.id);
    await close(D1);
    assert.equal((await noAnswer(support.agent, r.id)).status, 200);
    assert.deepEqual([(await noAnswer(support.agent, r.id)).status, (await messages(r.customerPhone, LOST)).map((m) => m.body)], [409, [persianKey(D1).replaceAll("-", "/").replace(/[0-9]/g, (c) => "۰۱۲۳۴۵۶۷۸۹"[Number(c)])]]);
    const now = await fresh(r.id);
    assert.deepEqual([now.status, now.assigneeId, now.appointmentAt, now.closureAt, now.lostDay?.toISOString().slice(0, 10), now.lostSmsFailed], ["appointment_scheduled", t1.userId, null, null, D1, false]);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: q.id } })).status, "accepted");
    assert.deepEqual([await ids("closed"), await ids("waiting")], [[], [r.id]]);
    assert.ok(await prisma.auditLog.findFirst({ where: { target: r.id, actorId: support.id, action: "request.time_lost" } }));
    assert.equal((await time(support.agent, r.id, tehranAt(D2, 11))).status, 200);
    assert.deepEqual([(await fresh(r.id)).lostDay, await ids("waiting")], [null, []]);
  });
  it("an SMS that can't go leaves the person on the list with a mark", async () => {
    const r = await reservation(D1, 11, { assigneeId: t1.userId }), noPhone = await reservation(D1, 15, { assigneeId: t1.userId, customerPhone: null });
    await close(D1);
    const provider = config.sms.provider;
    config.sms.provider = "smsir"; // no template set: the message is skipped
    try { assert.equal((await noAnswer(support.agent, r.id)).status, 200); } finally { config.sms.provider = provider; }
    await noAnswer(support.agent, noPhone.id);
    assert.deepEqual((await list()).waiting.map((x) => x.lostSmsFailed), [true, true]);
  });
  it("a technician who is stopped doesn't take the call entry with them", async () => {
    const own = await reservation(D1, 11, { assigneeId: t2.userId }), remote = await reservation(D1, 14, { assigneeId: t2.userId, type: "remote", visitChoice: null }), open = await reservation(D2, 11, { assigneeId: t2.userId });
    await close(D1);
    await prisma.$transaction((tx) => releaseHeldWork(tx, t2.userId, md.id, "suspended"));
    const waiting = (await list()).waiting;
    assert.deepEqual([own, remote, open].map((r) => waiting.find((w) => w.id === r.id)?.lostSmsFailed), [true, true, undefined]);
    assert.deepEqual([(await fresh(own.id)).lostDay?.toISOString().slice(0, 10), (await fresh(own.id)).closureAt, (await fresh(open.id)).lostDay], [D1, null, null]);
    // the remote one has a new technician: customer service can finish it
    await prisma.serviceRequest.update({ where: { id: remote.id }, data: { status: "assigned", assigneeId: t1.userId } });
    assert.equal((await time(support.agent, remote.id, tehranAt(D2, 15))).status, 200);
    assert.deepEqual([(await fresh(remote.id)).appointmentKind, (await fresh(remote.id)).lostDay], ["office", null]);
  });
  it("nobody is told until the provider said yes: a crash in between leaves the mark", async () => {
    const r = await reservation(D1, 11, { assigneeId: t1.userId });
    await close(D1);
    let during: boolean | undefined;
    const server = createServer(async (_q, s) => { during = (await fresh(r.id)).lostSmsFailed; s.writeHead(200, { "Content-Type": "application/json" }); s.end(JSON.stringify({ status: 1 })); });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const saved = { ...config.sms }, tpl = config.smsCancelledTemplate;
    Object.assign(config.sms, { provider: "smsir", apiKey: "k", base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }); Object.assign(config, { smsCancelledTemplate: "1" });
    try { await noAnswer(support.agent, r.id); } finally { Object.assign(config.sms, saved); Object.assign(config, { smsCancelledTemplate: tpl }); await new Promise((ok) => server.close(ok)); }
    assert.deepEqual([during, (await fresh(r.id)).lostSmsFailed], [true, false]);
  });
  it("a new time and «no answer» at the same moment: one wins, and no SMS when the new time won", async () => {
    for (let i = 0; i < 20; i++) {
      await resetRequests();
      const r = await reservation(D1, 11, { assigneeId: t1.userId, closureAt: new Date() });
      const [a, b] = await Promise.all([time(support.agent, r.id, tehranAt(D2, 11)), loseTime(r.id, "staff", support.id)]);
      const now = await fresh(r.id), sent = (await messages(r.customerPhone, LOST)).length;
      assert.equal(sent, b ? 1 : 0);
      if (b) assert.ok(a.status === 409 || now.appointmentAt, "a time set after the message is a new agreement");
      else assert.deepEqual([a.status, now.appointmentAt], [200, tehranAt(D2, 11)]);
    }
  });
});
