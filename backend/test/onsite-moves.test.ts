import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, approvedTechnician, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { moveApplication } from "../src/applications/transitions.js";
import { move, scheduleVisit, swapTechnician, VISIT_GAP_MINUTES } from "../src/requests/moves.js";

const H = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * H).toISOString();
let seq = 0;

describe("in-person visits: schedule, swap, no double booking", () => {
  let app: INestApplication;
  let adminId: string, t1: string, t2: string, remoteOnly: string;

  const onsite = (data: Record<string, unknown> = {}) => prisma.serviceRequest.create({ data: {
    code: `OS-${++seq}`, type: "onsite", category: "ارتقای رم", description: "x", visitChoice: "visit", status: "assigned", assigneeId: t1,
    quotes: { create: { kind: "visit_fee", listCredits: 50, credits: 50, status: "accepted" } }, ...data } }); // booked with its visit cost held
  const code = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as { message: string }).message; } };

  before(async () => {
    app = await makeApp();
    await resetAll();
    const admin = await adminWithTotp(app, "mv-admin@example.test");
    adminId = (await prisma.user.findUniqueOrThrow({ where: { email: "mv-admin@example.test" } })).id;
    t1 = (await approvedTechnician(app, admin.agent, "mv-t1@example.test")).userId;
    t2 = (await approvedTechnician(app, admin.agent, "mv-t2@example.test")).userId;
    remoteOnly = (await approvedTechnician(app, admin.agent, "mv-t3@example.test")).userId;
    for (const id of [t1, t2]) await prisma.technicianProfile.upsert({ where: { userId: id }, update: { onSite: true }, create: { userId: id, onSite: true } });
    await prisma.technicianProfile.upsert({ where: { userId: remoteOnly }, update: { onSite: false }, create: { userId: remoteOnly, onSite: false } });
  });
  beforeEach(async () => { await resetRequests(); });
  after(async () => { await app.close(); });

  it("gap is 120 minutes", () => assert.equal(VISIT_GAP_MINUTES, 120));

  it("schedule from assigned moves to appointment_scheduled with the booked kind", async () => {
    const home = await onsite();
    const office = await onsite({ visitChoice: "office", assigneeId: t2 });
    const a = await scheduleVisit(home.id, inHours(24), "زنگ بزن", adminId);
    const b = await scheduleVisit(office.id, inHours(48), undefined, adminId);
    assert.deepEqual([a.status, a.appointmentKind, a.appointmentNote], ["appointment_scheduled", "onsite", "زنگ بزن"]);
    assert.deepEqual([b.status, b.appointmentKind], ["appointment_scheduled", "office"]);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "request.appointment_scheduled", target: home.id, actorId: adminId } }));
  });

  it("reschedule keeps the status and is logged", async () => {
    const r = await onsite();
    const t0 = Date.now() + 24 * H;
    const first = await scheduleVisit(r.id, new Date(t0).toISOString(), undefined, adminId);
    const moved = await scheduleVisit(r.id, new Date(t0 + 0.5 * H).toISOString(), undefined, adminId); // 30 minutes later: no clash with itself
    assert.equal(moved.status, "appointment_scheduled");
    assert.equal(moved.appointmentAt!.getTime() - first.appointmentAt!.getTime(), 0.5 * H);
    const log = await prisma.auditLog.findFirst({ where: { action: "request.visit_rescheduled", target: r.id } });
    assert.deepEqual(log!.details, { from: first.appointmentAt!.toISOString(), to: moved.appointmentAt!.toISOString() });
  });

  it("refuses new, out-of-window and remote", async () => {
    assert.equal(await code(scheduleVisit((await onsite({ status: "new", assigneeId: null })).id, inHours(24), undefined, adminId)), "NOT_SCHEDULABLE");
    assert.equal(await code(scheduleVisit((await onsite()).id, inHours(24 * 800), undefined, adminId)), "APPOINTMENT_DETAILS_REQUIRED");
    const remote = await onsite({ type: "remote", assigneeId: t2 });
    assert.equal(await code(scheduleVisit(remote.id, inHours(24), undefined, adminId)), "REQUEST_NOT_FOUND");
    assert.equal(await code(swapTechnician(remote.id, t1, adminId)), "REQUEST_NOT_FOUND");
  });

  it("119 minutes from another visit clashes; exactly 120 is allowed", async () => {
    const a = await onsite({ status: "appointment_scheduled", appointmentKind: "onsite", appointmentAt: new Date(inHours(24)) });
    assert.ok(a);
    const b = await onsite({ status: "in_progress" });
    const at = Date.now() + 24 * H;
    assert.equal(await code(scheduleVisit(b.id, new Date(at + 119 * 60_000).toISOString(), undefined, adminId)), "VISIT_CLASH");
    // in_progress already held by t1 elsewhere is fine: the one-active index does not count appointment_scheduled
    assert.equal(await code(scheduleVisit(b.id, new Date(new Date(a.appointmentAt!).getTime() + 120 * 60_000).toISOString(), undefined, adminId)), "ok");
  });

  it("parallel schedules: one VISIT_CLASH", async () => {
    const a = await onsite({ status: "waiting_customer" });
    const b = await onsite({ status: "appointment_scheduled", appointmentKind: "onsite", appointmentAt: new Date(inHours(100)) });
    const res = await Promise.allSettled([scheduleVisit(a.id, inHours(24), undefined, adminId), scheduleVisit(b.id, inHours(25), undefined, adminId)]);
    assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((res.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message, "VISIT_CLASH");
  });

  it("technician's own appointment move gets VISIT_CLASH", async () => {
    await onsite({ status: "appointment_scheduled", appointmentKind: "onsite", appointmentAt: new Date(inHours(24)) });
    const mine = await onsite({ status: "in_progress" });
    const res = await code(move(mine.id, "appointment_scheduled", { kind: "technician", id: t1 }, { appointmentKind: "onsite", appointmentAt: inHours(25) }));
    assert.equal(res, "VISIT_CLASH");
  });

  it("swap keeps the visit time and is logged", async () => {
    const r = await onsite({ status: "appointment_scheduled", appointmentKind: "onsite", appointmentAt: new Date(inHours(24)) });
    const s = await swapTechnician(r.id, t2, adminId);
    assert.deepEqual([s.assigneeId, s.status, s.appointmentAt!.getTime()], [t2, "appointment_scheduled", r.appointmentAt!.getTime()]);
    const log = await prisma.auditLog.findFirst({ where: { action: "request.technician_swapped", target: r.id } });
    assert.deepEqual(log!.details, { from: t1, to: t2 });
  });

  it("a visit moved while a swap runs never double-books the new technician", async () => {
    for (let i = 0; i < 15; i++) {
      await resetRequests();
      const base = Date.now() + 24 * H;
      await onsite({ assigneeId: t2, status: "appointment_scheduled", appointmentKind: "onsite", appointmentAt: new Date(base + 10 * H) });
      const r = await onsite({ status: "appointment_scheduled", appointmentKind: "onsite", appointmentAt: new Date(base) });
      await Promise.allSettled([swapTechnician(r.id, t2, adminId), scheduleVisit(r.id, new Date(base + 10.5 * H).toISOString(), undefined, adminId)]);
      const t2Visits = (await prisma.serviceRequest.findMany({ where: { assigneeId: t2, status: "appointment_scheduled" }, orderBy: { appointmentAt: "asc" } }))
        .map((v) => v.appointmentAt!.getTime());
      for (let k = 1; k < t2Visits.length; k++) assert.ok(t2Visits[k] - t2Visits[k - 1] >= VISIT_GAP_MINUTES * 60_000, `round ${i}: clash`);
    }
  });

  it("swap refusals", async () => {
    const scheduled = { status: "appointment_scheduled", appointmentKind: "onsite", appointmentAt: new Date(inHours(24)) };
    assert.equal(await code(swapTechnician((await onsite()).id, t2, adminId)), "NOT_SWAPPABLE");
    const r = await onsite(scheduled);
    assert.equal(await code(swapTechnician(r.id, t1, adminId)), "SAME_TECHNICIAN");
    assert.equal(await code(swapTechnician(r.id, remoteOnly, adminId)), "NOT_ONSITE_TECHNICIAN");
    await onsite({ ...scheduled, assigneeId: t2, appointmentAt: new Date(inHours(24.5)) });
    assert.equal(await code(swapTechnician(r.id, t2, adminId)), "VISIT_CLASH");
  });

  it("suspending a technician returns their scheduled visits to the queue, without the old time", async () => {
    const r = await onsite({ status: "appointment_scheduled", assigneeId: t2, appointmentKind: "onsite", appointmentAt: new Date(inHours(30)), appointmentNote: "زنگ بزن" });
    const job = await prisma.quote.create({ data: { requestId: r.id, kind: "job", technicianId: t2, listCredits: 30, credits: 30, status: "sent" } });
    const a = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: t2 } });
    await moveApplication(a.id, "suspended", { kind: "admin", id: adminId }, { reason: "بررسی" });
    const now = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
    assert.deepEqual([now.status, now.assigneeId, now.appointmentAt, now.appointmentKind, now.appointmentNote], ["new", null, null, null, null]);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: job.id } })).status, "cancelled");
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "request.unassigned", target: r.id } }));
  });
});
