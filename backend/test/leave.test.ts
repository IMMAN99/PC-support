import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { activeLeave, endOf } from "../src/leave/leave.service.js";
import { adminWithTotp, approvedTechnician, createAdmin, makeApp, ORIGIN, PASSWORD, prisma, resetAll, signIn, type Agent } from "./helpers.js";

const H = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describe("hourly leave (T-6)", () => {
  let app: INestApplication;
  let admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); await prisma.leaveRequest.deleteMany(); admin = (await adminWithTotp(app)).agent; });

  const post = (a: Agent, path: string, body: object = {}) => a.post(path).set("Origin", ORIGIN).send(body);
  const ask = (a: Agent, body: Record<string, unknown>) => post(a, "/api/technician/leave", body);
  const tech = (email = "lv1@example.test") => approvedTechnician(app, admin, email);
  const bad = async (a: Agent, body: Record<string, unknown>, code: string) => {
    const res = await ask(a, body);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.message, code);
  };
  const seed = (technicianId: string, startsAt: Date, hours: number, status: "pending" | "approved" = "approved") =>
    prisma.leaveRequest.create({ data: { technicianId, startsAt, hours, status } });

  it("admin list: last 90 days plus waiting rows; older decided rows are left out (C-18)", async () => {
    const t = await tech();
    const old = await seed(t.userId, new Date(Date.now() - 100 * 24 * H), 2, "approved");
    const oldPending = await seed(t.userId, new Date(Date.now() - 100 * 24 * H), 2, "pending");
    const recent = await seed(t.userId, new Date(Date.now() - 10 * 24 * H), 2, "approved");
    const ids = ((await admin.get("/api/admin/leave")).body as { id: string }[]).map((r) => r.id);
    assert.ok(!ids.includes(old.id));
    assert.ok(ids.includes(oldPending.id) && ids.includes(recent.id));
  });

  it("admin list: pending rows are never cut by the cap on history (C-18)", async () => {
    const { config } = await import("../src/config.js");
    const saved = config.adminListLimit; config.adminListLimit = 3;
    try {
      const t = await tech();
      const oldPending = await seed(t.userId, new Date(Date.now() - 60 * 24 * H), 2, "pending");
      for (let i = 1; i <= 4; i++) await seed(t.userId, new Date(Date.now() - i * H * 3), 2, "approved");
      const body = (await admin.get("/api/admin/leave")).body as { id: string; status: string }[];
      assert.ok(body.some((r) => r.id === oldPending.id), "pending row shown");
      assert.equal(body.filter((r) => r.status === "approved").length, 3, "history capped");
    } finally { config.adminListLimit = saved; }
  });

  it("create: at most 20 requests per technician per 24 hours, even when each is cancelled (audit SA-21)", async () => {
    const t = await tech();
    for (let i = 1; i <= 20; i++) {
      const r = await ask(t.agent, { startsAt: iso(i * 24 * H), hours: 1 });
      assert.equal(r.status, 201, `request ${i}`);
      assert.equal((await post(t.agent, `/api/technician/leave/${r.body.id}/cancel`)).status, 204);
    }
    const res = await ask(t.agent, { startsAt: iso(30 * 24 * H), hours: 1 });
    assert.equal(res.status, 429);
    assert.equal(res.body.message, "TOO_MANY_ATTEMPTS");
  });

  it("create: at most 5 pending requests per technician", async () => {
    const t = await tech();
    for (let i = 1; i <= 5; i++) assert.equal((await ask(t.agent, { startsAt: iso(i * 24 * H), hours: 1 })).status, 201);
    const res = await ask(t.agent, { startsAt: iso(6 * 24 * H), hours: 1 });
    assert.equal(res.status, 409);
    assert.equal(res.body.message, "TOO_MANY_PENDING_LEAVES");
  });

  it("create: whole hours 1–10, reason ≤ 300, valid date, not in the past", async () => {
    const t = await tech();
    const startsAt = iso(2 * H);
    for (const hours of [0, 11, 2.5, "3", null, undefined, -1]) await bad(t.agent, { startsAt, hours }, "LEAVE_HOURS");
    await bad(t.agent, { startsAt, hours: 2, reason: "ا".repeat(301) }, "REASON_TOO_LONG");
    for (const d of ["abc", "2026-13-45T10:00:00+03:30", "2026-11-05T10:00:00", "2026-11-05", 12345, null, undefined]) await bad(t.agent, { startsAt: d, hours: 2 }, "INVALID_DATE");
    await bad(t.agent, { startsAt: iso(-60_000), hours: 2 }, "LEAVE_IN_PAST");

    for (const hours of [1, 10]) {
      const ok = await ask(t.agent, { startsAt, hours, reason: " سفر کوتاه " });
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      assert.deepEqual(Object.keys(ok.body).sort(), ["createdAt", "decisionReason", "endDecision", "endDecisionReason", "endRequestReason", "endRequestedAt", "endedAt", "hours", "id", "reason", "startsAt", "status"]);
      assert.equal(ok.body.status, "pending");
      assert.equal(ok.body.reason, "سفر کوتاه");
      assert.equal(ok.body.startsAt, startsAt);
    }
    assert.equal((await ask(t.agent, { startsAt, hours: 1, reason: "ا".repeat(300) })).status, 201);
    assert.equal((await ask(t.agent, { startsAt, hours: 1, reason: "   " })).body.reason, null);
    // Tehran offset is understood: 10:00+03:30 is 06:30Z
    const tz = await ask(t.agent, { startsAt: "2099-01-05T10:00:00+03:30", hours: 3 });
    assert.equal(tz.body.startsAt, "2099-01-05T06:30:00.000Z");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "leave.requested", target: tz.body.id, actorId: t.userId } });
    assert.doesNotMatch(JSON.stringify(audit.details), /سفر/);
  });

  it("list: own requests only, newest first", async () => {
    const a = await tech("la@example.test");
    const b = await tech("lb@example.test");
    const first = (await ask(a.agent, { startsAt: iso(H), hours: 1 })).body;
    const second = (await ask(a.agent, { startsAt: iso(2 * H), hours: 2 })).body;
    await ask(b.agent, { startsAt: iso(H), hours: 1 });
    const list = (await a.agent.get("/api/technician/leave")).body;
    assert.deepEqual(list.map((x: { id: string }) => x.id), [second.id, first.id]);
    assert.equal((await b.agent.get("/api/technician/leave")).body.length, 1);
  });

  it("cancel: pending and approved-before-start → 204; started or foreign or decided → refused", async () => {
    const a = await tech("ca@example.test");
    const b = await tech("cb@example.test");
    const pending = (await ask(a.agent, { startsAt: iso(H), hours: 1 })).body;
    assert.equal((await post(b.agent, `/api/technician/leave/${pending.id}/cancel`)).status, 404, "someone else's leave looks missing");
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: pending.id } })).status, "pending");
    assert.equal((await post(a.agent, `/api/technician/leave/${pending.id}/cancel`)).status, 204);
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: pending.id } })).status, "cancelled");
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "leave.cancelled", target: pending.id, actorId: a.userId } }));
    const again = await post(a.agent, `/api/technician/leave/${pending.id}/cancel`);
    assert.equal(again.status, 409);
    assert.equal(again.body.message, "NOT_CANCELLABLE");

    const future = await seed(a.userId, new Date(Date.now() + H), 2);
    assert.equal((await post(a.agent, `/api/technician/leave/${future.id}/cancel`)).status, 204);

    const started = await seed(a.userId, new Date(Date.now() - H), 3);
    const res = await post(a.agent, `/api/technician/leave/${started.id}/cancel`);
    assert.equal(res.status, 409);
    assert.equal(res.body.message, "NOT_CANCELLABLE");
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: started.id } })).status, "approved");

    const rejected = await prisma.leaveRequest.create({ data: { technicianId: a.userId, startsAt: new Date(Date.now() + H), hours: 1, status: "rejected" } });
    assert.equal((await post(a.agent, `/api/technician/leave/${rejected.id}/cancel`)).status, 409);
  });

  it("admin list: pending first then by start; overlaps name other approved leave that intersects", async () => {
    const a = await tech("aa@example.test");
    const b = await tech("ab@example.test");
    const base = Date.now() + 24 * H;
    const approved = await seed(a.userId, new Date(base), 3); // base .. base+3h
    const touching = await seed(a.userId, new Date(base + 3 * H), 1); // starts exactly when the first ends
    const pending = await seed(b.userId, new Date(base + 2 * H), 2, "pending"); // base+2h .. base+4h
    const later = await seed(b.userId, new Date(base + 10 * H), 1, "pending");

    const res = await admin.get("/api/admin/leave");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.map((r: { id: string }) => r.id), [pending.id, later.id, approved.id, touching.id]);
    const row = res.body[0];
    assert.deepEqual(Object.keys(row).sort(), ["createdAt", "decisionReason", "endDecision", "endDecisionReason", "endRequestReason", "endRequestedAt", "endedAt", "hours", "id", "overlaps", "reason", "startsAt", "status", "technician"]);
    assert.deepEqual(row.technician, { id: b.userId, name: row.technician.name });
    assert.deepEqual(row.overlaps.map((o: { id: string }) => o.id).sort(), [approved.id, touching.id].sort());
    const o = row.overlaps.find((x: { id: string }) => x.id === approved.id);
    assert.deepEqual(Object.keys(o).sort(), ["hours", "id", "startsAt", "technicianName"]);
    assert.equal(o.hours, 3);
    assert.deepEqual(res.body[1].overlaps, [], "no overlap");
    assert.deepEqual(res.body[2].overlaps, [], "back to back is not an overlap");
  });

  it("decide: approve/reject need a pending request, reject needs a reason, both audited", async () => {
    const t = await tech();
    const mk = async () => (await ask(t.agent, { startsAt: iso(5 * H), hours: 2 })).body.id as string;
    const id = await mk();
    const noReason = await post(admin, `/api/admin/leave/${id}/reject`);
    assert.equal(noReason.status, 400);
    assert.equal(noReason.body.message, "REASON_REQUIRED");
    assert.equal((await post(admin, `/api/admin/leave/${id}/reject`, { reason: "  " })).status, 400);
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id } })).status, "pending");

    assert.equal((await post(admin, `/api/admin/leave/${id}/approve`)).status, 204);
    const done = await prisma.leaveRequest.findUniqueOrThrow({ where: { id } });
    assert.equal(done.status, "approved");
    assert.ok(done.decidedBy && done.decidedAt);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "leave.approved", target: id } }));
    for (const act of ["approve", "reject"]) {
      const res = await post(admin, `/api/admin/leave/${id}/${act}`, { reason: "نه" + "ه" });
      assert.equal(res.status, 409);
      assert.equal(res.body.message, "NOT_PENDING");
    }

    const id2 = await mk();
    assert.equal((await post(admin, `/api/admin/leave/${id2}/reject`, { reason: "نیروی کافی نداریم" })).status, 204);
    const rej = (await t.agent.get("/api/technician/leave")).body.find((x: { id: string }) => x.id === id2);
    assert.equal(rej.status, "rejected");
    assert.equal(rej.decisionReason, "نیروی کافی نداریم");
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "leave.rejected", target: id2 } }));
    assert.equal((await post(admin, `/api/admin/leave/${id2}/approve`)).status, 409);

    // a technician cancelling first wins the race: the admin's decision is refused
    const id3 = await mk();
    await post(t.agent, `/api/technician/leave/${id3}/cancel`);
    assert.equal((await post(admin, `/api/admin/leave/${id3}/approve`)).body.message, "NOT_PENDING");
    assert.equal((await post(admin, `/api/admin/leave/${"00000000-0000-4000-8000-000000000000"}/approve`)).status, 404);
  });

  it("decide: a pending leave whose window already ended cannot be approved (409 LEAVE_ENDED) but can be rejected", async () => {
    const t = await tech();
    const ended = await seed(t.userId, new Date(Date.now() - 3 * H), 2, "pending"); // ended an hour ago
    const running = await seed(t.userId, new Date(Date.now() - H), 2, "pending"); // started, still running
    const res = await post(admin, `/api/admin/leave/${ended.id}/approve`);
    assert.equal(res.status, 409);
    assert.equal(res.body.message, "LEAVE_ENDED");
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: ended.id } })).status, "pending");
    assert.equal((await post(admin, `/api/admin/leave/${running.id}/approve`)).status, 204);
    assert.equal((await post(admin, `/api/admin/leave/${ended.id}/reject`, { reason: "گذشته است" })).status, 204);
  });

  it("only an admin with TOTP decides; technicians cannot approve their own leave", async () => {
    const t = await tech();
    const id = (await ask(t.agent, { startsAt: iso(H), hours: 1 })).body.id;
    assert.equal((await post(t.agent, `/api/admin/leave/${id}/approve`)).status, 403);
    await createAdmin("nototp@example.test", "No TOTP", PASSWORD);
    const noTotp = (await signIn(app, "nototp@example.test")).agent;
    assert.equal((await noTotp.get("/api/admin/leave")).status, 403);
    assert.equal((await post(noTotp, `/api/admin/leave/${id}/approve`)).status, 403);
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id } })).status, "pending");
  });

  it("activeLeave: only approved leave covering now; the end instant is already over", async () => {
    const t = await tech();
    const start = new Date("2030-01-01T10:00:00.000Z");
    await seed(t.userId, start, 2);
    await seed(t.userId, new Date(start.getTime() - 5 * H), 10, "pending");
    assert.equal(await activeLeave(t.userId, new Date(start.getTime() - 1)), null, "not started");
    assert.deepEqual(await activeLeave(t.userId, start), { until: new Date(start.getTime() + 2 * H) }, "start instant counts");
    assert.deepEqual(await activeLeave(t.userId, new Date(start.getTime() + 2 * H - 1)), { until: new Date(start.getTime() + 2 * H) });
    assert.equal(await activeLeave(t.userId, new Date(start.getTime() + 2 * H)), null, "ending exactly now is over");
    await seed(t.userId, new Date(start.getTime() + H), 4); // overlapping approved leave: the later end wins
    assert.deepEqual(await activeLeave(t.userId, new Date(start.getTime() + 90 * 60_000)), { until: new Date(start.getTime() + 5 * H) });
  });
});

describe("request to end an approved leave early (Task 8)", () => {
  let app: INestApplication;
  let admin: Agent;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });
  beforeEach(async () => { await resetAll(); await prisma.leaveRequest.deleteMany(); admin = (await adminWithTotp(app)).agent; });

  const post = (a: Agent, path: string, body: object = {}) => a.post(path).set("Origin", ORIGIN).send(body);
  const endReq = (a: Agent, id: string, body: object = {}) => post(a, `/api/technician/leave/${id}/end-request`, body);
  const approveEnd = (id: string) => post(admin, `/api/admin/leave/${id}/end/approve`);
  const rejectEnd = (id: string, body: object = {}) => post(admin, `/api/admin/leave/${id}/end/reject`, body);
  const mine = async (a: Agent, id: string) => (await a.get("/api/technician/leave")).body.find((x: { id: string }) => x.id === id);
  const running = (technicianId: string, over: Partial<{ startsAt: Date; hours: number; status: "pending" | "approved" }> = {}) =>
    prisma.leaveRequest.create({ data: { technicianId, startsAt: new Date(Date.now() - H), hours: 3, status: "approved", ...over } });
  const refused = (res: { status: number; body: { message?: string } }, status: number, code: string) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.equal(res.body.message, code);
  };

  it("endOf: the early end replaces the planned one", () => {
    const startsAt = new Date("2030-01-01T10:00:00.000Z");
    assert.equal(endOf({ startsAt, hours: 2, endedAt: null }).toISOString(), "2030-01-01T12:00:00.000Z");
    assert.equal(endOf({ startsAt, hours: 2, endedAt: new Date("2030-01-01T11:00:00.000Z") }).toISOString(), "2030-01-01T11:00:00.000Z");
  });

  it("end-request: only own approved leave that is in progress; once at a time; may ask again after a rejection", async () => {
    const a = await approvedTechnician(app, admin, "e1@example.test");
    const b = await approvedTechnician(app, admin, "e2@example.test");
    const future = await running(a.userId, { startsAt: new Date(Date.now() + H) });
    const pending = await running(a.userId, { status: "pending" });
    const over = await running(a.userId, { startsAt: new Date(Date.now() - 5 * H), hours: 2 });
    for (const l of [future, pending, over]) refused(await endReq(a.agent, l.id), 409, "NOT_ENDABLE");

    const live = await running(a.userId);
    refused(await endReq(b.agent, live.id), 404, "LEAVE_NOT_FOUND");
    refused(await endReq(a.agent, live.id, { reason: "ا".repeat(301) }), 400, "REASON_TOO_LONG");
    refused(await endReq(a.agent, live.id, { reason: 5 }), 400, "INVALID_TEXT");
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live.id } })).endRequestedAt, null);

    assert.equal((await endReq(a.agent, live.id, { reason: " کارم زود تمام شد " })).status, 204);
    const row = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live.id } });
    assert.ok(row.endRequestedAt);
    assert.equal(row.endRequestReason, "کارم زود تمام شد");
    refused(await endReq(a.agent, live.id), 409, "END_REQUEST_OPEN");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "leave.end_requested", target: live.id, actorId: a.userId } });
    assert.doesNotMatch(JSON.stringify(audit.details), /زود/);

    const seen = await mine(a.agent, live.id);
    assert.ok(seen.endRequestedAt);
    assert.equal(seen.endDecision, null);
    assert.equal(seen.endedAt, null);

    assert.equal((await rejectEnd(live.id, { reason: "کسی جایگزین نیست" })).status, 204);
    const again = await endReq(a.agent, live.id);
    assert.equal(again.status, 204, "a rejected request may be asked again");
    const reopened = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live.id } });
    assert.equal(reopened.endDecision, null);
    assert.equal(reopened.endDecisionReason, null);
    assert.equal(reopened.endDecidedBy, null);
    assert.equal(reopened.endDecidedAt, null);
    assert.equal(reopened.endRequestReason, null);
  });

  it("approve: ends the leave now; presence, online count and overlaps follow the new end", async () => {
    const a = await approvedTechnician(app, admin, "e3@example.test");
    const other = await approvedTechnician(app, admin, "e4@example.test");
    const live = await running(a.userId);
    const later = await prisma.leaveRequest.create({ data: { technicianId: other.userId, startsAt: new Date(Date.now() + 30 * 60_000), hours: 1, status: "pending" } });
    const overlapsOf = async () => (await admin.get("/api/admin/leave")).body.find((r: { id: string }) => r.id === later.id).overlaps.map((o: { id: string }) => o.id);
    assert.deepEqual(await overlapsOf(), [live.id], "before: the planned end (+2h) overlaps");

    refused(await approveEnd(live.id), 409, "NO_END_REQUEST");
    assert.equal((await endReq(a.agent, live.id, { reason: "x" })).status, 204);
    assert.ok((await a.agent.get("/api/presence/me")).body.onLeaveUntil);
    const before = Date.now();
    assert.equal((await approveEnd(live.id)).status, 204);
    const done = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live.id } });
    assert.equal(done.endDecision, "approved");
    assert.ok(done.endedAt && done.endedAt.getTime() >= before - 1000 && done.endedAt.getTime() <= Date.now());
    assert.equal(done.endDecidedBy && typeof done.endDecidedBy, "string");
    assert.ok(done.endDecidedAt);
    assert.equal(done.status, "approved");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "leave.end_approved", target: live.id } });
    assert.doesNotMatch(JSON.stringify(audit.details), /x/);

    assert.equal(await activeLeave(a.userId), null);
    assert.deepEqual(await overlapsOf(), [], "after: the shorter end no longer overlaps");
    const view = await mine(a.agent, live.id);
    assert.equal(view.endDecision, "approved");
    assert.equal(view.endedAt, done.endedAt?.toISOString());
    refused(await approveEnd(live.id), 409, "NO_END_REQUEST");
    refused(await endReq(a.agent, live.id), 409, "NOT_ENDABLE");
    refused(await post(a.agent, `/api/technician/leave/${live.id}/cancel`), 409, "NOT_CANCELLABLE");
  });

  it("approve: a leave that ended naturally meanwhile → 409 LEAVE_ENDED", async () => {
    const a = await approvedTechnician(app, admin, "e5@example.test");
    const live = await running(a.userId);
    assert.equal((await endReq(a.agent, live.id)).status, 204);
    await prisma.leaveRequest.update({ where: { id: live.id }, data: { startsAt: new Date(Date.now() - 5 * H) } });
    refused(await approveEnd(live.id), 409, "LEAVE_ENDED");
    const row = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live.id } });
    assert.equal(row.endedAt, null);
    assert.equal(row.endDecision, null);
  });

  it("reject: needs a reason, leaves the leave unchanged, technician sees the reason; only while pending", async () => {
    const a = await approvedTechnician(app, admin, "e6@example.test");
    const live = await running(a.userId);
    refused(await rejectEnd(live.id, { reason: "ممکن نیست" }), 409, "NO_END_REQUEST");
    assert.equal((await endReq(a.agent, live.id)).status, 204);
    refused(await rejectEnd(live.id), 400, "REASON_REQUIRED");
    refused(await rejectEnd(live.id, { reason: "  " }), 400, "REASON_REQUIRED");
    assert.equal((await rejectEnd(live.id, { reason: "کسی جایگزین نیست" })).status, 204);
    const row = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live.id } });
    assert.equal(row.endedAt, null);
    assert.equal(row.endDecision, "rejected");
    assert.equal(row.status, "approved");
    assert.equal(await activeLeave(a.userId) !== null, true);
    const seen = await mine(a.agent, live.id);
    assert.equal(seen.endDecision, "rejected");
    assert.equal(seen.endDecisionReason, "کسی جایگزین نیست");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "leave.end_rejected", target: live.id } });
    assert.doesNotMatch(JSON.stringify(audit.details), /جایگزین/);
    refused(await rejectEnd(live.id, { reason: "دوباره" }), 409, "NO_END_REQUEST");
    assert.equal((await post(admin, `/api/admin/leave/${"00000000-0000-4000-8000-000000000000"}/end/approve`)).status, 404);
  });

  it("admin list: a leave with a pending end request sorts with the waiting ones; only an admin with TOTP decides", async () => {
    const a = await approvedTechnician(app, admin, "e7@example.test");
    const older = await running(a.userId, { startsAt: new Date(Date.now() - 8 * H), hours: 2 }); // plain approved, started earlier
    const live = await running(a.userId);
    const waiting = await prisma.leaveRequest.create({ data: { technicianId: a.userId, startsAt: new Date(Date.now() + 40 * H), hours: 1, status: "pending" } });
    const order = async () => (await admin.get("/api/admin/leave")).body;
    assert.deepEqual((await order()).map((r: { id: string }) => r.id), [waiting.id, older.id, live.id]);
    assert.equal((await endReq(a.agent, live.id, { reason: "سلام" })).status, 204);
    const rows = await order();
    assert.deepEqual(rows.map((r: { id: string }) => r.id), [live.id, waiting.id, older.id], "waiting rows by start, then the rest");
    assert.equal(rows[0].endRequestReason, "سلام");
    assert.ok(rows[0].endRequestedAt);

    assert.equal((await post(a.agent, `/api/admin/leave/${live.id}/end/approve`)).status, 403);
    assert.equal((await post(a.agent, `/api/admin/leave/${live.id}/end/reject`, { reason: "x" })).status, 403);
    await createAdmin("nototp2@example.test", "No TOTP", PASSWORD);
    const noTotp = (await signIn(app, "nototp2@example.test")).agent;
    assert.equal((await post(noTotp, `/api/admin/leave/${live.id}/end/approve`)).status, 403);
    assert.equal((await post(noTotp, `/api/admin/leave/${live.id}/end/reject`, { reason: "x" })).status, 403);
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live.id } })).endDecision, null);
  });

  it("an end request nobody answered expires with the leave: not waiting any more, approve and reject → 409 LEAVE_ENDED", async () => {
    const a = await approvedTechnician(app, admin, "e8@example.test");
    const old = await running(a.userId, { startsAt: new Date(Date.now() - 9 * H), hours: 2 });
    await prisma.leaveRequest.update({ where: { id: old.id }, data: { endRequestedAt: new Date(Date.now() - 8 * H), endRequestReason: "x" } });
    const newer = await running(a.userId, { startsAt: new Date(Date.now() - 20 * H), hours: 1 }); // plain approved, started earlier
    const ids = async () => (await admin.get("/api/admin/leave")).body.map((r: { id: string }) => r.id);
    assert.deepEqual(await ids(), [newer.id, old.id], "the moot request no longer sorts first");
    refused(await approveEnd(old.id), 409, "LEAVE_ENDED");
    refused(await rejectEnd(old.id, { reason: "دیگر لازم نیست" }), 409, "LEAVE_ENDED");
    const row = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: old.id } });
    assert.equal(row.endDecision, null);
    assert.equal(row.endedAt, null);
  });

  it("the guarded updates themselves refuse a leave that ran out after the row was read", async () => {
    const a = await approvedTechnician(app, admin, "e9@example.test");
    // Reads the row as it was, then lets the leave run out before the guarded update (the Prisma delegate is a proxy, so patch by assignment).
    const staleThenExpire = async <T>(method: "findUnique" | "findFirst", id: string, run: () => Promise<T>) => {
      const delegate = prisma.leaveRequest as unknown as Record<string, (args: unknown) => Promise<unknown>>;
      const original = delegate[method];
      delegate[method] = async (args) => {
        const stale = await original.call(delegate, args);
        await prisma.leaveRequest.update({ where: { id }, data: { startsAt: new Date(Date.now() - 9 * H) } });
        return stale;
      };
      try { return await run(); } finally { delegate[method] = original; }
    };

    const live = await running(a.userId);
    assert.equal((await endReq(a.agent, live.id)).status, 204);
    refused(await staleThenExpire("findUnique", live.id, () => approveEnd(live.id)), 409, "NO_END_REQUEST");
    const row = await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live.id } });
    assert.equal(row.endedAt, null, "approve guard: no early end on a leave that is over");
    assert.equal(row.endDecision, null);

    const live2 = await running(a.userId);
    refused(await staleThenExpire("findFirst", live2.id, () => endReq(a.agent, live2.id)), 409, "END_REQUEST_OPEN");
    assert.equal((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: live2.id } })).endRequestedAt, null, "request guard: no dead row");
  });
});
