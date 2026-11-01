import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { activeLeave } from "../src/leave/leave.service.js";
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
      assert.deepEqual(Object.keys(ok.body).sort(), ["createdAt", "decisionReason", "hours", "id", "reason", "startsAt", "status"]);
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
    assert.deepEqual(Object.keys(row).sort(), ["createdAt", "decisionReason", "hours", "id", "overlaps", "reason", "startsAt", "status", "technician"]);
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
