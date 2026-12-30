import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, approvedTechnician, createRequest, customerAgent, makeApp, prisma, request, resetAll, resetRequests, signIn } from "./helpers.js";
import { post } from "./job-helpers.js";
import { staff } from "./money-helpers.js";
import { createAdmin } from "../src/cli/create-admin.js";
import { config } from "../src/config.js";
import { eraseOldStaffMessages } from "../src/retention/retention.js";
import { notify } from "../src/staff-messages/notify.js";

type Item = { id: string; kind: string; code: string | null; count: number | null; rush: string | null; link: string; createdAt: string; unread: boolean };
const list = async (a: Agent) => (await a.get("/api/messages").expect(200)).body as { unread: number; items: Item[] };

describe("a worker's own messages", () => {
  let app: INestApplication, md: { agent: Agent; id: string }, support: { agent: Agent; id: string }, ops: { agent: Agent; id: string };
  let tech: { agent: Agent; userId: string };
  const make = async () => { const r = await createRequest(app); await prisma.staffMessage.deleteMany(); return r; };
  before(async () => {
    app = await makeApp();
    await resetAll();
    md = await staff(app, "sm-md@example.test", ["md"]);
    support = await staff(app, "sm-support@example.test", ["support"]);
    ops = await staff(app, "sm-ops@example.test", ["head_of_ops"]);
    tech = await approvedTechnician(app, md.agent, "sm-tech@example.test");
  });
  beforeEach(async () => { await resetRequests(); await prisma.staffMessage.deleteMany(); });
  after(async () => { await app.close(); });

  it("goes to each person once and not to the one who did it", async () => {
    await notify(prisma, "disputed", "t1", [support.id, ops.id, support.id], { by: ops.id, code: "PC-AAAAAA" });
    assert.deepEqual((await prisma.staffMessage.findMany()).map((m) => [m.userId, m.kind, m.code]), [[support.id, "disputed", "PC-AAAAAA"]]);
  });
  it("a second event renews the message instead of adding one", async () => {
    await notify(prisma, "disputed", "t1", [support.id], { count: 1 });
    const old = new Date(Date.now() - 3_600_000);
    await prisma.staffMessage.updateMany({ data: { createdAt: old, readAt: old, smsAt: old, smsTries: 1, smsRetryAt: old } });
    await notify(prisma, "disputed", "t1", [support.id], { count: 2, sms: false });
    const [m, ...more] = await prisma.staffMessage.findMany();
    assert.equal(more.length, 0);
    assert.deepEqual([m.count, m.readAt, m.smsAt, m.smsTries, m.smsRetryAt, m.sms, m.createdAt > old], [2, null, null, 0, null, false, true]);
  });
  it("a change that fails leaves no message", async () => {
    await assert.rejects(prisma.$transaction(async (tx) => { await notify(tx, "disputed", "t1", [support.id]); throw new Error("no"); }));
    assert.equal(await prisma.staffMessage.count(), 0);
  });
  it("everyone sees only their own; reading somebody else's answers 404 and changes nothing", async () => {
    await notify(prisma, "taken_away", "t1", [tech.userId]);
    const { items: [mine], unread } = await list(tech.agent);
    assert.deepEqual([unread, mine.kind, mine.link, mine.unread], [1, "taken_away", "/dashboard/tech", true]);
    assert.deepEqual(await list(support.agent), { unread: 0, items: [] });
    await post(support.agent, `/api/messages/${mine.id}/read`).expect(404);
    assert.equal((await list(tech.agent)).unread, 1);
    await post(tech.agent, `/api/messages/${mine.id}/read`).expect(200);
    const after1 = await list(tech.agent);
    assert.deepEqual([after1.unread, after1.items[0].unread], [0, false]);
  });
  it("stops counting by itself when somebody took the request, and the link fits the reader", async () => {
    const r = await make();
    await notify(prisma, "request_new", r.id, [tech.userId, md.id], { code: r.code });
    assert.deepEqual((await list(tech.agent)).unread, 1);
    assert.deepEqual((await list(md.agent)).items.filter((m) => m.kind === "request_new").map((m) => m.link), ["/dashboard/office/work"]);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "assigned", assigneeId: md.id } });
    const { unread, items } = await list(tech.agent);
    assert.deepEqual([unread, items[0].unread], [0, false]);
    // passed on to a senior: not work for this technician
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "escalated", assigneeId: null } });
    assert.equal((await list(tech.agent)).unread, 0);
  });
  it("prices and notes count only while the request is still this technician's", async () => {
    const r = await make();
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "in_progress", assigneeId: tech.userId } });
    await notify(prisma, "customer_note", r.id, [tech.userId], { code: r.code });
    const a = await list(tech.agent);
    assert.deepEqual([a.unread, a.items[0].link], [1, `/dashboard/tech/requests/${r.id}`]);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { assigneeId: md.id } });
    assert.equal((await list(tech.agent)).unread, 0);
  });
  it("opening the request reads its messages", async () => {
    const r = await make();
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "in_progress", assigneeId: tech.userId } });
    await notify(prisma, "customer_note", r.id, [tech.userId, md.id], { code: r.code });
    await tech.agent.get(`/api/requests/${r.id}`).expect(200);
    assert.deepEqual((await prisma.staffMessage.findMany({ where: { readAt: null } })).map((m) => m.userId), [md.id]);
  });
  it("«read all» leaves a message that came after the page's list", async () => {
    await notify(prisma, "taken_away", "t1", [tech.userId]);
    const until = (await list(tech.agent)).items[0].createdAt;
    await new Promise((r) => setTimeout(r, 5));
    await notify(prisma, "taken_away", "t2", [tech.userId]);
    await post(tech.agent, "/api/messages/read-all", { until }).expect(200);
    assert.equal((await list(tech.agent)).unread, 1);
    for (const bad of [undefined, 5, "x", {}]) await post(tech.agent, "/api/messages/read-all", { until: bad }).expect(400);
  });
  it("«read all» waits for an SMS round that holds the rows, instead of skipping them", async () => {
    await notify(prisma, "taken_away", "t1", [tech.userId]);
    const until = (await list(tech.agent)).items[0].createdAt;
    let locked = () => {}; const ready = new Promise<void>((r) => { locked = r; });
    const round = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`staff-sms:${tech.userId}`}))`;
      await tx.$queryRaw`SELECT id FROM staff_message WHERE "userId" = ${tech.userId} FOR UPDATE`;
      locked(); await new Promise((r) => setTimeout(r, 400));
    });
    await ready;
    await post(tech.agent, "/api/messages/read-all", { until }).expect(200); await round;
    assert.equal((await list(tech.agent)).unread, 0);
  });
  it("a lost role hides the messages of that role", async () => {
    await notify(prisma, "office_opened", "2026-12-26", [support.id]);
    assert.equal((await list(support.agent)).unread, 1);
    await prisma.staffRoleGrant.deleteMany({ where: { userId: support.id } });
    assert.deepEqual(await list(support.agent), { unread: 0, items: [] });
    await prisma.staffRoleGrant.create({ data: { userId: support.id, role: "support", grantedBy: md.id, reason: "test" } });
  });
  it("only workers may ask: no visitor, customer, stopped technician or admin without two-step", async () => {
    await request(app.getHttpServer()).get("/api/messages").expect(401);
    await (await customerAgent(app)).agent.get("/api/messages").expect(403);
    await prisma.technicianApplication.update({ where: { userId: tech.userId }, data: { status: "suspended" } });
    await tech.agent.get("/api/messages").expect(403);
    await prisma.technicianApplication.update({ where: { userId: tech.userId }, data: { status: "approved" } });
    await createAdmin("sm-plain@example.test", "Plain", "correct-horse-battery-staple");
    await (await signIn(app, "sm-plain@example.test")).agent.get("/api/messages").expect(403);
  });
  it("asking marks the panel open, renews no sign-in cookie and isn't limited by the shared address", async () => {
    const saved = config.authRateLimit;
    (config as { authRateLimit: boolean }).authRateLimit = true;
    try {
      const res = await tech.agent.get("/api/messages").expect(200);
      assert.equal(res.headers["set-cookie"], undefined);
      assert.ok(Date.now() - (await prisma.staffPanel.findUniqueOrThrow({ where: { userId: tech.userId } })).lastSeenAt!.getTime() < 5000);
      for (let i = 0; i < 130; i++) await tech.agent.get("/api/messages").expect(200);
    } finally { (config as { authRateLimit: boolean }).authRateLimit = saved; }
  });
  it("messages go after 30 days, and with the account", async () => {
    const now = new Date(), days = (n: number) => new Date(now.getTime() - n * 86_400_000);
    await notify(prisma, "taken_away", "old", [tech.userId]); await notify(prisma, "taken_away", "newer", [tech.userId]);
    await prisma.staffMessage.updateMany({ where: { target: "old" }, data: { createdAt: days(30.1) } });
    await prisma.staffMessage.updateMany({ where: { target: "newer" }, data: { createdAt: days(29.9) } });
    assert.equal(await eraseOldStaffMessages(now), 1);
    assert.deepEqual((await prisma.staffMessage.findMany()).map((m) => m.target), ["newer"]);
    await prisma.user.delete({ where: { id: ops.id } });
    assert.equal(await prisma.staffPanel.count({ where: { userId: ops.id } }), 0);
  });
});
