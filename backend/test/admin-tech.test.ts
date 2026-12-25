import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { RequestDetailController } from "../src/requests/queue.controller.js";
import { adminWithTotp, approvedTechnician, createAdmin, createRequest, type Agent, makeApp, ORIGIN, prisma, request, resetAll,
  resetRequests, signIn } from "./helpers.js";

describe("admins do technician work (phase 2)", () => {
  let app: INestApplication;
  let admin: Agent, admin2: Agent, plain: Agent;
  let adminId: string, admin2Id: string, plainId: string;
  const post = (a: Agent, url: string, body: object = {}) => a.post(url).set("Origin", ORIGIN).send(body);
  const online = async () => (await request(app.getHttpServer()).get("/api/presence")).body.online as number;

  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    admin = (await adminWithTotp(app, "a1@example.test")).agent;
    admin2 = (await adminWithTotp(app, "a2@example.test")).agent;
    adminId = (await prisma.user.findUniqueOrThrow({ where: { email: "a1@example.test" } })).id;
    admin2Id = (await prisma.user.findUniqueOrThrow({ where: { email: "a2@example.test" } })).id;
    plainId = await createAdmin("a3@example.test", "No Totp", "correct-horse-battery-staple");
    plain = (await signIn(app, "a3@example.test")).agent;
  });
  after(async () => { await app.close(); });

  it("admin with two-step switches available and is counted", async () => {
    assert.equal((await post(admin, "/api/presence/heartbeat", { available: true })).status, 200);
    assert.equal(await online(), 1);
    assert.equal((await admin.get("/api/presence/me")).body.available, true);
    await post(admin, "/api/presence/heartbeat", { available: false });
  });

  it("admin without two-step is refused and never counted", async () => {
    for (const r of [await post(plain, "/api/presence/heartbeat", { available: true }), await plain.get("/api/queue"),
      await post(plain, "/api/queue/00000000-0000-4000-8000-000000000000/claim")]) {
      assert.equal(r.status, 403);
      assert.match(JSON.stringify(r.body), /TOTP_REQUIRED/);
    }
    await prisma.technicianPresence.create({ data: { userId: plainId, available: true, lastSeenAt: new Date() } });
    assert.equal(await online(), 0);
  });

  it("admin sees escalated requests", async () => {
    const r = await createRequest(app);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "escalated" } });
    const q = (await admin.get("/api/queue")).body;
    assert.equal(q.isSenior, true);
    assert.ok(q.escalated.some((x: { id: string }) => x.id === r.id));
    await prisma.serviceRequest.delete({ where: { id: r.id } });
  });

  it("admin claims, works own request, history carries admin id; release works", async () => {
    const r = await createRequest(app);
    assert.equal((await post(admin, `/api/queue/${r.id}/claim`)).body.status, "assigned");
    for (const [to, body] of [["in_progress", {}], ["waiting_customer", { note: "منتظر مشتری" }], ["resolved", { note: "حل شد" }]] as const) {
      const m = await post(admin, `/api/requests/${r.id}/move`, { to, ...body });
      assert.equal(m.status, 200, JSON.stringify(m.body));
    }
    const events = await prisma.requestEvent.findMany({ where: { requestId: r.id, toStatus: { not: "new" } } });
    assert.ok(events.length === 4 && events.every((e) => e.actorId === adminId));
    const audits = await prisma.auditLog.findMany({ where: { target: r.id, action: { startsWith: "request.", not: "request.created" } } });
    assert.ok(audits.length === 4 && audits.every((a) => a.actorId === adminId));

    const r2 = await createRequest(app);
    await post(admin, `/api/queue/${r2.id}/claim`);
    const rel = await post(admin, `/api/requests/${r2.id}/release`);
    assert.equal(rel.status, 200);
    assert.equal(rel.body.status, "new");
    await prisma.serviceRequest.deleteMany();
  });

  it("admin cannot do technician moves on another's request, but may cancel", async () => {
    const t = await approvedTechnician(app, admin, "at1@example.test");
    const r = await createRequest(app);
    await post(t.agent, `/api/queue/${r.id}/claim`);
    await post(t.agent, `/api/requests/${r.id}/move`, { to: "in_progress" });
    assert.equal((await post(admin, `/api/requests/${r.id}/move`, { to: "waiting_customer" })).status, 403);
    assert.equal((await post(admin, `/api/requests/${r.id}/move`, { to: "cancelled", note: "لغو توسط مدیر" })).status, 200);
    await prisma.serviceRequest.deleteMany();
  });

  it("one active request for admins too, same refusal as a technician", async () => {
    const t = await approvedTechnician(app, admin, "at2@example.test");
    const a = await createRequest(app), b = await createRequest(app), c = await createRequest(app), d = await createRequest(app);
    assert.equal((await post(t.agent, `/api/queue/${a.id}/claim`)).status, 200);
    const tech = await post(t.agent, `/api/queue/${b.id}/claim`);
    assert.equal((await post(admin, `/api/queue/${c.id}/claim`)).status, 200);
    const second = await post(admin, `/api/queue/${d.id}/claim`);
    assert.equal(tech.status, 409);
    assert.equal(second.status, tech.status);
    assert.equal(second.body.message, tech.body.message);
    assert.equal(second.body.message, "ONE_ACTIVE_ONLY");
    await prisma.serviceRequest.deleteMany();
  });

  const guarded = (a: Agent, id: string) => [() => a.get("/api/queue"), () => post(a, "/api/presence/heartbeat", { available: true }),
    () => post(a, `/api/queue/${id}/claim`)];
  const UNKNOWN = "00000000-0000-4000-8000-000000000000";

  it("a staff session ends 24 hours after sign-in, even when used every day", async () => {
    const o = (await adminWithTotp(app, "old@example.test")).agent;
    const id = (await prisma.user.findUniqueOrThrow({ where: { email: "old@example.test" } })).id;
    assert.ok((await o.get("/api/auth/get-session")).body?.user);
    await prisma.session.updateMany({ where: { userId: id }, data: { createdAt: new Date(Date.now() - 25 * 3600_000) } });
    assert.equal((await o.get("/api/auth/get-session")).body, null);
    assert.equal(await prisma.session.count({ where: { userId: id } }), 0);
    assert.equal((await o.get("/api/queue")).status, 401);
  });

  it("banned admin is refused on presence, queue, claim and not counted", async () => {
    const b = (await adminWithTotp(app, "ban@example.test")).agent;
    const id = (await prisma.user.findUniqueOrThrow({ where: { email: "ban@example.test" } })).id;
    await post(b, "/api/presence/heartbeat", { available: true });
    await prisma.user.update({ where: { id }, data: { banned: true } });
    assert.equal(await online(), 0);
    for (const call of guarded(b, UNKNOWN)) assert.ok([401, 403].includes((await call()).status));
    await prisma.user.update({ where: { id }, data: { banned: false } });
    await prisma.technicianPresence.deleteMany({ where: { userId: id } });
  });

  it("two-step turned off after sign-in is refused at once, also on own request detail and move", async () => {
    const s = (await adminWithTotp(app, "stale@example.test")).agent;
    const id = (await prisma.user.findUniqueOrThrow({ where: { email: "stale@example.test" } })).id;
    const r = await createRequest(app);
    assert.equal((await post(s, `/api/queue/${r.id}/claim`)).status, 200);
    await prisma.user.update({ where: { id }, data: { twoFactorEnabled: false } });
    for (const call of guarded(s, UNKNOWN)) {
      const res = await call();
      assert.equal(res.status, 403);
      assert.equal(res.body.message, "TOTP_REQUIRED");
    }
    const mv = await post(s, `/api/requests/${r.id}/move`, { to: "in_progress" });
    assert.equal(mv.status, 403);
    assert.equal(mv.body.message, "TOTP_REQUIRED");
    const dt = await s.get(`/api/requests/${r.id}`);
    assert.equal(dt.status, 403);
    assert.equal(dt.body.message, "TOTP_REQUIRED");
    await prisma.user.update({ where: { id }, data: { twoFactorEnabled: true } });
    await prisma.serviceRequest.deleteMany();
  });

  it("own-request detail and move re-check the database when the session copy disagrees", async () => {
    await adminWithTotp(app, "disagree@example.test");
    const id = (await prisma.user.findUniqueOrThrow({ where: { email: "disagree@example.test" } })).id;
    const r = await createRequest(app);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "assigned", assigneeId: id } });
    const ctl = new RequestDetailController();
    const session = { user: { id, role: "admin", twoFactorEnabled: true, banned: false } } as never;
    const req = { ip: "127.0.0.1", headers: {} } as never;
    const code = async (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
    for (const [data, expected] of [[{ twoFactorEnabled: false }, "TOTP_REQUIRED"], [{ twoFactorEnabled: true, banned: true }, "TECHNICIANS_ONLY"]] as const) {
      await prisma.user.update({ where: { id }, data });
      assert.equal(await code(ctl.detail(r.id, session, req)), expected);
      assert.equal(await code(ctl.move(r.id, { to: "in_progress" }, session, req)), expected);
    }
    await prisma.user.update({ where: { id }, data: { twoFactorEnabled: true, banned: false } });
    assert.equal(await code(ctl.move(r.id, { to: "in_progress" }, session, req)), "ok");
    await prisma.serviceRequest.deleteMany();
  });

  it("admin release of another's request is 403; unknown id is 404", async () => {
    const t = await approvedTechnician(app, admin, "at3@example.test");
    const r = await createRequest(app);
    await post(t.agent, `/api/queue/${r.id}/claim`);
    const rel = await post(admin, `/api/requests/${r.id}/release`);
    assert.equal(rel.status, 403);
    assert.equal(rel.body.message, "NOT_YOUR_REQUEST");
    assert.equal((await post(admin, `/api/requests/${UNKNOWN}/move`, { to: "cancelled", note: "x" })).status, 404);
    assert.equal((await admin.get(`/api/requests/${UNKNOWN}`)).status, 404);
    await prisma.serviceRequest.deleteMany();
  });

  it("admin cancels own request", async () => {
    const r = await createRequest(app);
    await post(admin2, `/api/queue/${r.id}/claim`);
    assert.equal((await post(admin2, `/api/requests/${r.id}/move`, { to: "cancelled", note: "لغو" })).status, 200);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).status, "cancelled");
    await prisma.serviceRequest.deleteMany();
  });

  it("admin assigns an escalated request to an admin", async () => {
    const r = await createRequest(app);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "escalated" } });
    const res = await post(admin, `/api/admin/requests/${r.id}/assign`, { technicianId: admin2Id });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "assigned");
    await prisma.serviceRequest.deleteMany();
  });

  it("assign to admin with two-step; admin without is refused", async () => {
    const list = (await admin.get("/api/admin/technicians")).body as { id: string; isSenior: boolean }[];
    const me = list.find((x) => x.id === admin2Id);
    assert.ok(me && me.isSenior === true);
    assert.ok(!list.some((x) => x.id === plainId));
    const r = await createRequest(app);
    assert.equal((await post(admin, `/api/admin/requests/${r.id}/assign`, { technicianId: admin2Id })).body.status, "assigned");
    const r2 = await createRequest(app);
    const bad = await post(admin, `/api/admin/requests/${r2.id}/assign`, { technicianId: plainId });
    assert.equal(bad.status, 409);
    assert.match(JSON.stringify(bad.body), /NOT_AN_APPROVED_TECHNICIAN/);
  });
  it("removing an admin who holds a request returns it to the queue", async () => {
    const { agent: h } = await adminWithTotp(app, "holder@example.test");
    const hid = (await prisma.user.findUniqueOrThrow({ where: { email: "holder@example.test" } })).id;
    const r = await createRequest(app);
    assert.equal((await post(h, `/api/queue/${r.id}/claim`)).body.status, "assigned");
    await prisma.user.update({ where: { id: adminId }, data: { isOwner: true } }); // only an owner removes an admin
    assert.equal((await admin.delete(`/api/admin/admins/${hid}`).set("Origin", ORIGIN)).status, 204);
    const row = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
    assert.equal(row.status, "new");
    assert.equal(row.assigneeId, null);
    assert.ok(await prisma.requestEvent.findFirst({ where: { requestId: r.id, toStatus: "new", actorId: adminId } }));
    assert.ok(await prisma.auditLog.findFirst({ where: { target: r.id, action: "request.unassigned", actorId: adminId, details: { path: ["reason"], equals: "admin_removed" } } }));
    assert.equal(await prisma.session.count({ where: { userId: hid } }), 0);
    await prisma.serviceRequest.deleteMany();
  });

  it("admin with two-step and NULL banned is listed as assignable", async () => {
    const { agent: n } = await adminWithTotp(app, "nullban@example.test");
    void n;
    await prisma.$executeRaw`UPDATE "user" SET banned = NULL WHERE email = 'nullban@example.test'`;
    const nid = (await prisma.user.findUniqueOrThrow({ where: { email: "nullban@example.test" } })).id;
    const list = (await admin.get("/api/admin/technicians")).body as { id: string }[];
    assert.ok(list.some((x) => x.id === nid));
  });

  it("a banned approved technician is not assignable and not in the assign menu (audit C-12)", async () => {
    const t = await approvedTechnician(app, admin, "banned-tech@example.test");
    await prisma.user.update({ where: { id: t.userId }, data: { banned: true } });
    const r = await createRequest(app);
    const res = await post(admin, `/api/admin/requests/${r.id}/assign`, { technicianId: t.userId });
    assert.equal(res.status, 409);
    assert.match(JSON.stringify(res.body), /NOT_AN_APPROVED_TECHNICIAN/);
    const list = (await admin.get("/api/admin/technicians")).body as { id: string }[];
    assert.ok(!list.some((x) => x.id === t.userId));
    await prisma.serviceRequest.deleteMany();
  });
});
