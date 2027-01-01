import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, createRequest, makeApp, makeInside, ORIGIN, prisma, resetAll, resetRequests } from "./helpers.js";
import { staff } from "./money-helpers.js";
import { setAccess } from "./old-roles.js";
import { tehranAt, tehranIso, tehranWeekday } from "../src/reservations/office-days.js";
import { sweepStaffSms } from "../src/staff-messages/sms.js";
import { sweepNotTaken } from "../src/team/not-taken.js";

type P = { agent: Agent; id: string };
const MIN = 60_000;
const ago = (min: number) => new Date(Date.now() - min * MIN);

describe("the team page", () => {
  let app: INestApplication, md: P, lead: P, dispatcher: P, worker: P, t1: P, t2: P, n = 0;
  const call = (a: Agent, method: "get" | "post" | "put", path: string, body?: object) => { const r = a[method](`/api/${path}`).set("Origin", ORIGIN); return body ? r.send(body) : r; };
  const team = async (who = lead) => { const r = await call(who.agent, "get", "admin/team"); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const rowOf = async (id: string) => (await team()).people.find((p: { id: string }) => p.id === id);
  const presence = (userId: string, o: Partial<{ available: boolean; lastSeenAt: Date; freeSince: Date | null }> = {}) => { const d = { available: true, lastSeenAt: new Date(), freeSince: ago(30), ...o }; return prisma.technicianPresence.upsert({ where: { userId }, create: { userId, ...d }, update: d }); };
  const daysOff = (userId: string, days: number[]) => prisma.technicianProfile.update({ where: { userId }, data: { daysOff: days } });
  const job = (data: object = {}) => prisma.serviceRequest.create({ data: { code: `TM-${Date.now()}-${++n}`, type: "remote", category: "شبکه", description: "راز مشتری", customerName: "نام مشتری", customerPhone: "09121112233", status: "new", ...data } });
  const leave = (technicianId: string, startsAt: Date, data: object = {}) => prisma.leaveRequest.create({ data: { technicianId, startsAt, hours: 1, status: "approved", ...data } });
  before(async () => {
    app = await makeApp(); await resetAll();
    md = await staff(app, "tm-md@example.test", ["md"]);
    lead = await staff(app, "tm-lead@example.test", ["team.contact"]);
    dispatcher = await staff(app, "tm-disp@example.test", ["dispatcher"]);
    worker = await staff(app, "tm-work@example.test", ["technician_work"]);
    const t = async (email: string, senior = false) => { const x = await approvedTechnician(app, md.agent, email, senior); return { agent: x.agent, id: x.userId }; };
    t1 = await t("tm-t1@example.test"); t2 = await t("tm-t2@example.test", true);
  });
  beforeEach(async () => {
    await resetRequests();
    for (const t of [prisma.technicianPresence, prisma.staffPanel, prisma.staffMessage, prisma.leaveRequest, prisma.devOutbox]) await (t as typeof prisma.devOutbox).deleteMany();
    await prisma.technicianProfile.updateMany({ data: { daysOff: [] } });
  });
  after(async () => { await app.close(); });

  it("who sees it: an admin and the new job; not who assigns or takes requests, nor a technician", async () => {
    for (const who of [md, lead]) assert.equal((await call(who.agent, "get", "admin/team")).status, 200);
    for (const who of [dispatcher, worker, t1]) for (const [m, path, body] of [["get", "admin/team"], ["post", `admin/team/${t2.id}/phone`], ["put", `admin/team/${t2.id}/days-off`, { days: [] }]] as const)
      assert.equal((await call(who.agent, m, path, body)).status, 403, path);
  });
  it("the new job opens nothing else: no assigning, no taking, no list of requests", async () => {
    const r = await job();
    for (const [m, path, body] of [["post", `admin/requests/${r.id}/assign`, { technicianId: t1.id }], ["get", "admin/technicians"], ["get", "admin/requests"], ["post", `queue/${r.id}/claim`], ["get", `requests/${r.id}`]] as const)
      assert.equal((await call(lead.agent, m, path, body)).status, 403, path);
  });
  it("one row per approved technician and per office person who takes requests; no number and nothing of a customer", async () => {
    await job({ status: "in_progress", assigneeId: t1.id, claimedAt: ago(20) });
    const body = await team(), ids = body.people.map((p: { id: string }) => p.id);
    assert.deepEqual(new Set(ids), new Set([md.id, worker.id, t1.id, t2.id])); // an admin may take requests too
    const text = JSON.stringify(body);
    for (const u of await prisma.user.findMany({ select: { phoneNumber: true } })) assert.ok(!u.phoneNumber || !text.includes(u.phoneNumber), "no number in the list");
    for (const secret of ["راز مشتری", "نام مشتری", "09121112233"]) assert.ok(!text.includes(secret), secret);
    assert.deepEqual([body.people.find((p: P) => p.id === t2.id).isSenior, body.people.find((p: P) => p.id === worker.id).staff], [true, true]);
    await prisma.technicianApplication.update({ where: { userId: t2.id }, data: { status: "suspended" } });
    try { assert.equal(await rowOf(t2.id), undefined); } finally { await prisma.technicianApplication.update({ where: { userId: t2.id }, data: { status: "approved" } }); }
  });
  it("the state in words, and what they do now", async () => {
    const state = async () => (await rowOf(t1.id)).state;
    assert.equal(await state(), "offline");
    await prisma.staffPanel.create({ data: { userId: t1.id, lastSeenAt: new Date() } });
    assert.equal(await state(), "away", "the dashboard is open, the switch is off");
    await presence(t1.id);
    let row = await rowOf(t1.id);
    assert.deepEqual([row.state, row.freeSince, row.job], ["available", (await prisma.technicianPresence.findUniqueOrThrow({ where: { userId: t1.id } })).freeSince!.toISOString(), null]);
    const r = await job({ status: "waiting_customer", assigneeId: t1.id, claimedAt: ago(20) });
    row = await rowOf(t1.id);
    assert.deepEqual([row.state, row.freeSince, row.job.code, row.job.since], ["busy", null, r.code, r.claimedAt!.toISOString()]);
    await resetRequests();
    await presence(t1.id, { lastSeenAt: ago(3) }); await prisma.staffPanel.deleteMany();
    row = await rowOf(t1.id);
    assert.deepEqual([row.state, row.freeSince], ["offline", null]);
    assert.ok(Math.abs(Date.parse(row.lastSeenAt) - ago(3).getTime()) < 5000);
    await daysOff(t1.id, [tehranWeekday(new Date())]);
    assert.equal(await state(), "day_off");
    await presence(t1.id);
    row = await rowOf(t1.id);
    assert.deepEqual([row.state, row.dayOff], ["available", true], "working on a day off: what is true now");
    const l = await leave(t1.id, ago(10));
    row = await rowOf(t1.id);
    assert.deepEqual([row.state, row.leaveUntil, row.freeSince], ["on_leave", new Date(l.startsAt.getTime() + 60 * MIN).toISOString(), null]);
  });
  it("top: waiting requests, the oldest, who is free (as the website counts, without those over the debt limit)", async () => {
    assert.deepEqual([(await team()).waiting.count, (await team()).waiting.oldestAt, (await team()).free], [0, null, 0]);
    const old = await job({ createdAt: ago(40), status: "escalated" }); await job(); await job({ status: "resolved", createdAt: ago(90) });
    await presence(t1.id); await presence(t2.id); await presence(worker.id, { available: false });
    let body = await team();
    assert.deepEqual([body.waiting.count, body.waiting.oldestAt, body.free], [2, old.createdAt.toISOString(), 2]);
    await prisma.techWalletEntry.create({ data: { technicianId: t1.id, change: -2_000_001, reason: "direct_job_share" } });
    body = await team();
    await prisma.techWalletEntry.create({ data: { technicianId: t1.id, change: 2_000_001, reason: "repayment" } });
    assert.equal(body.free, 1);
  });

  describe("free since", () => {
    const since = async () => (await prisma.technicianPresence.findUniqueOrThrow({ where: { userId: t1.id } })).freeSince;
    const beat = (available: boolean) => call(t1.agent, "post", "presence/heartbeat", { available });
    it("from the moment the switch goes on; a heartbeat keeps it; after a gap or a switch off it starts again", async () => {
      await beat(true);
      const first = (await since())!;
      assert.ok(Date.now() - first.getTime() < 5000);
      await prisma.technicianPresence.update({ where: { userId: t1.id }, data: { freeSince: ago(30) } });
      const kept = await since();
      await beat(true);
      assert.deepEqual(await since(), kept);
      await beat(false); await beat(true);
      assert.ok((await since())! > kept!);
      await prisma.technicianPresence.update({ where: { userId: t1.id }, data: { freeSince: ago(30), lastSeenAt: ago(3) } });
      await beat(true);
      assert.ok(Date.now() - (await since())!.getTime() < 5000, "nobody knows what happened in between");
    });
    it("from the end of the last job, whoever ended it", async () => {
      const r = await job();
      for (const end of ["release", "unassign", "resolved"]) {
        await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "new", assigneeId: null } });
        await presence(t1.id, { freeSince: ago(60) });
        assert.equal((await call(t1.agent, "post", `queue/${r.id}/claim`)).status, 200);
        assert.ok((await since())! < ago(59), "taking one doesn't change it");
        const res = end === "release" ? await call(t1.agent, "post", `requests/${r.id}/release`) : end === "unassign" ? await call(md.agent, "post", `admin/requests/${r.id}/unassign`)
          : (await call(t1.agent, "post", `requests/${r.id}/move`, { to: "in_progress" }), await call(t1.agent, "post", `requests/${r.id}/move`, { to: "resolved", note: "تمام" }));
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.ok((await since())! > ago(1), end);
      }
    });
  });

  describe("the number", () => {
    it("only when asked for, with a line in the activity log", async () => {
      const { phoneNumber } = await prisma.user.findUniqueOrThrow({ where: { id: t1.id } });
      const res = await call(lead.agent, "post", `admin/team/${t1.id}/phone`);
      assert.deepEqual([res.status, res.body], [200, { phone: phoneNumber }]);
      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "technician.phone_viewed", target: t1.id }, orderBy: { createdAt: "desc" } });
      assert.equal(log.actorId, lead.id);
      assert.ok(!JSON.stringify(log).includes(phoneNumber!));
    });
    it("only of somebody on the page", async () => {
      for (const id of [dispatcher.id, "00000000-0000-4000-8000-000000000000"]) assert.equal((await call(lead.agent, "post", `admin/team/${id}/phone`)).status, 404);
    });
  });

  describe("days off", () => {
    it("start with Friday; the technician and the office see and change them, each change in the log", async () => {
      await prisma.technicianProfile.create({ data: { userId: "fresh" } });
      assert.deepEqual((await prisma.technicianProfile.delete({ where: { userId: "fresh" } })).daysOff, [5]);
      assert.deepEqual((await call(t1.agent, "put", "technician/days-off", { days: [5, 4, 5] })).body, { days: [4, 5] });
      assert.deepEqual((await rowOf(t1.id)).daysOff, [4, 5]);
      assert.deepEqual((await call(lead.agent, "put", `admin/team/${t1.id}/days-off`, { days: [6] })).body, { days: [6] });
      assert.deepEqual((await call(t1.agent, "get", "technician/days-off")).body, { days: [6] });
      const log = await prisma.auditLog.findMany({ where: { action: "technician.days_off_set", target: t1.id }, orderBy: { createdAt: "asc" } });
      assert.deepEqual(log.map((l) => [l.actorId, l.details]), [[t1.id, { from: [], to: [4, 5] }], [lead.id, { from: [4, 5], to: [6] }]]);
    });
    it("only real weekdays, and only for a technician", async () => {
      for (const days of [undefined, "5", [7], [-1], [1.5], ["5"], [null]]) assert.equal((await call(t1.agent, "put", "technician/days-off", { days })).status, 400, String(days));
      assert.equal((await call(lead.agent, "put", `admin/team/${worker.id}/days-off`, { days: [] })).status, 404);
      assert.equal((await rowOf(worker.id)).daysOff, null);
    });
    it("no SMS about a new request on a day off, also when the message is from the day before; other messages go", async () => {
      await presence(t1.id); await presence(t2.id);
      await daysOff(t1.id, [tehranWeekday(new Date())]);
      const r = await createRequest(app), sms = async (userId: string) => (await prisma.staffMessage.findFirstOrThrow({ where: { userId, kind: "request_new", target: r.id } })).sms;
      assert.deepEqual([await sms(t1.id), await sms(t2.id)], [false, true]);
      const noon = tehranAt("2026-12-25", 12); // a Friday
      await prisma.staffMessage.updateMany({ where: { userId: t1.id }, data: { sms: true, createdAt: tehranAt("2026-12-24", 23) } });
      await daysOff(t1.id, [5]);
      assert.equal(await sweepStaffSms(noon, { only: t1.id }), 0);
      await prisma.staffMessage.create({ data: { userId: t1.id, kind: "taken_away", target: "x", createdAt: noon } });
      assert.equal(await sweepStaffSms(noon, { only: t1.id }), 1);
      await prisma.staffMessage.deleteMany({ where: { kind: "taken_away" } }); await prisma.staffPanel.deleteMany();
      await prisma.staffMessage.updateMany({ where: { userId: t1.id }, data: { smsAt: null } });
      await daysOff(t1.id, [4]);
      assert.equal(await sweepStaffSms(noon, { only: t1.id }), 1, "a day off ends at midnight in Tehran");
    });
  });

  describe("not taken today", () => {
    /** An alert six minutes ago to somebody who was free, about a request that still waits. */
    const alert = async (userId = t1.id, o: { at?: Date; status?: "new" | "escalated"; request?: object } = {}) => {
      const at = o.at ?? ago(6), r = await job({ createdAt: at, status: o.status ?? "new", ...o.request });
      await prisma.requestEvent.create({ data: { requestId: r.id, toStatus: r.status, createdAt: at } });
      const m = await prisma.staffMessage.create({ data: { userId, kind: "request_new", target: r.id, code: r.code, createdAt: at } });
      return { r, m, at };
    };
    const count = async (id = t1.id) => (await rowOf(id)).notTaken;
    const moved = (requestId: string, min: number, from: "new" | "assigned", to: "assigned" | "cancelled" | "new", at: Date) => prisma.requestEvent.create({ data: { requestId, fromStatus: from, toStatus: to, createdAt: new Date(at.getTime() + min * MIN) } });

    it("counts once, also with two servers and in the next round", async () => {
      await presence(t1.id); await alert();
      await Promise.all([1, 2, 3].map(() => sweepNotTaken(new Date())));
      await sweepNotTaken(new Date());
      assert.equal(await count(), 1);
      await alert(); await sweepNotTaken(new Date());
      assert.equal(await count(), 2);
    });
    it("not before five minutes", async () => {
      await presence(t1.id); await alert(t1.id, { at: ago(4.5) });
      await sweepNotTaken(new Date()); assert.equal(await count(), 0);
      await sweepNotTaken(new Date(Date.now() + MIN)); assert.equal(await count(), 1);
    });
    it("taken or cancelled within the five minutes: no; a little later: yes, it did wait", async () => {
      await presence(t1.id);
      for (const to of ["assigned", "cancelled"] as const) {
        const { r, at } = await alert(); await moved(r.id, 4.9, "new", to, at);
        await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: to } });
        await sweepNotTaken(new Date()); assert.equal(await count(), 0, to);
      }
      const { r, at } = await alert(); await moved(r.id, 5.5, "new", "assigned", at);
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "assigned", assigneeId: t2.id, claimedAt: new Date(at.getTime() + 5.5 * MIN) } });
      await sweepNotTaken(new Date()); assert.equal(await count(), 1);
    });
    it("a note of the customer is no move", async () => {
      await presence(t1.id); const { r, at } = await alert();
      await prisma.requestEvent.create({ data: { requestId: r.id, fromStatus: "new", toStatus: "new", note: "x", byCustomer: true, createdAt: new Date(at.getTime() + MIN) } });
      await sweepNotTaken(new Date()); assert.equal(await count(), 1);
    });
    it("only who was available and free for the whole time", async () => {
      const none = async (why: string, set: () => Promise<unknown>, undo: () => Promise<unknown> = async () => {}) => { await prisma.staffMessage.deleteMany(); await presence(t1.id); await alert(); await set(); await sweepNotTaken(new Date()); assert.equal(await prisma.staffMessage.count({ where: { notTakenAt: { not: null } } }), 0, why); await undo(); };
      await none("switched off", () => presence(t1.id, { available: false }));
      await none("not there any more", () => presence(t1.id, { lastSeenAt: ago(3) }));
      await none("came after the alert", () => presence(t1.id, { freeSince: ago(5.5) }));
      await none("unknown since when", () => presence(t1.id, { freeSince: null }));
      await none("took another job", async () => { await job({ status: "assigned", assigneeId: t1.id, claimedAt: ago(3) }); }, resetRequests);
      await none("leave began", () => leave(t1.id, ago(2)), () => prisma.leaveRequest.deleteMany());
      await none("leave that is already over again", () => leave(t1.id, ago(5), { endedAt: ago(3) }), () => prisma.leaveRequest.deleteMany());
      await none("a day off", () => daysOff(t1.id, [tehranWeekday(ago(6))]), () => daysOff(t1.id, []));
      await none("over the debt limit", () => prisma.techWalletEntry.create({ data: { technicianId: t1.id, change: -2_000_001, reason: "direct_job_share" } }), () => prisma.techWalletEntry.create({ data: { technicianId: t1.id, change: 2_000_001, reason: "repayment" } }));
      const stage = (status: "approved" | "suspended") => () => prisma.technicianApplication.update({ where: { userId: t1.id }, data: { status } });
      await none("stopped", stage("suspended"), stage("approved"));
      await prisma.staffMessage.deleteMany();
      await alert(); await sweepNotTaken(new Date()); assert.equal(await count(), 1, "and without any of these it counts");
    });
    it("office staff who take requests too, but not once that job is gone", async () => {
      await presence(worker.id); await alert(worker.id);
      await sweepNotTaken(new Date()); assert.equal(await count(worker.id), 1);
      await prisma.staffMessage.deleteMany(); await alert(worker.id);
      await setAccess(worker.id, []);
      await sweepNotTaken(new Date());
      await setAccess(worker.id, ["technician_work"]);
      assert.equal(await count(worker.id), 0);
    });
    it("only today's, by the day in Tehran", async () => {
      await presence(t1.id); const { m } = await alert();
      const midnight = tehranAt(tehranIso(new Date()), 0);
      await prisma.staffMessage.update({ where: { id: m.id }, data: { createdAt: new Date(midnight.getTime() - 1), notTakenAt: new Date(midnight.getTime() - 1) } });
      assert.equal(await count(), 0);
      await prisma.staffMessage.update({ where: { id: m.id }, data: { createdAt: midnight, notTakenAt: midnight } });
      assert.equal(await count(), 1);
    });
  });

  it("an owner inside an office person's account: as on the pages beside it, recorded with the owner's name", async () => {
    const other = await staff(app, "tm-inside@example.test", ["team.contact"]);
    await prisma.user.update({ where: { id: md.id }, data: { isOwner: true } });
    await makeInside(other.id, md.id);
    assert.equal((await call(other.agent, "post", `admin/team/${t1.id}/phone`)).status, 200);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "technician.phone_viewed" }, orderBy: { createdAt: "desc" } });
    assert.deepEqual([log.actorId, (log.details as { insideOf?: string }).insideOf], [md.id, other.id]);
  });
});
