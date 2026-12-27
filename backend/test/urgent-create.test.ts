import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createRequest, customerAgent, makeApp, ORIGIN, prisma, REMOTE_REQUEST, withHumanCheck } from "./helpers.js";
import { giveLot } from "./money-helpers.js";
import { jobCast, type Customer } from "./job-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { startPlanMonth } from "../src/plans/plans.js";
import { freeNowCount, onlineCount } from "../src/presence/presence.controller.js";

const send = (c: Customer, body: Record<string, unknown>) => withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send({ ...REMOTE_REQUEST, ...body });
const feeOf = (requestId: string) => prisma.quote.findMany({ where: { requestId, kind: "urgent_fee" } });
const subscribe = (userId: string) => prisma.$transaction((tx) => startPlanMonth(tx, { userId, plan: "home", paymentId: randomUUID(), amountToman: 1_995_000 }));

describe("asking for an urgent request", () => {
  let app: INestApplication;
  let cast: Awaited<ReturnType<typeof jobCast>>;
  before(async () => { app = await makeApp(); cast = await jobCast(app, `uc${Date.now()}`); });
  after(async () => { await app.close(); });

  it("onsite → 400 URGENT_REMOTE_ONLY; not a boolean → 400", async () => {
    const c = await customerAgent(app);
    const r = await send(c, { type: "onsite", visitChoice: "office", urgent: true });
    assert.deepEqual([r.status, r.body.message], [400, "URGENT_REMOTE_ONLY"]);
    const bad = await send(c, { urgent: "yes" });
    assert.deepEqual([bad.status, bad.body.message], [400, "INVALID_URGENT"]);
  });
  it("fee 0 turns the option off → 400 URGENT_OFF", async () => {
    await prisma.setting.create({ data: { key: "urgent.fee_credits", value: 0, updatedBy: "test" } });
    try {
      const r = await send(await customerAgent(app), { urgent: true });
      assert.deepEqual([r.status, r.body.message], [400, "URGENT_OFF"]);
    } finally { await prisma.setting.delete({ where: { key: "urgent.fee_credits" } }); }
  });
  it("not enough credits → 409 and no request is created", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 29, 7000);
    const r = await send(c, { urgent: true });
    assert.deepEqual([r.status, r.body.message], [409, "NOT_ENOUGH_CREDITS"]);
    assert.equal(await prisma.serviceRequest.count({ where: { customerId: c.userId } }), 0);
    assert.equal((await balanceOf(c.userId)).available, 29);
  });
  it("urgent holds 30 credits, sets the deadline and goes on top", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    const r = await createRequest(app, { urgent: true }, c);
    assert.deepEqual([r.urgent, r.priority], [true, true]);
    assert.ok(Math.abs(r.urgentUntil!.getTime() - Date.now() - 15 * 60_000) < 5000);
    const [q, ...rest] = await feeOf(r.id);
    assert.equal(rest.length, 0);
    assert.deepEqual([q.status, q.payMethod, q.credits, q.tomanValue], ["accepted", "credits", 30, 210_000]);
    assert.equal((await balanceOf(c.userId)).available, 70);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "request.urgent", target: r.id } }));
    const seen = (await c.agent.get(`/api/customer/requests/${r.code}`)).body;
    assert.deepEqual([seen.urgent, seen.urgentUntil], [true, r.urgentUntil!.toISOString()]);
    const queue = (await cast.t1.agent.get("/api/queue")).body.waiting as { code: string; urgent: boolean; urgentUntil: string }[];
    assert.deepEqual(queue.filter((x) => x.code === r.code).map((x) => [x.urgent, x.urgentUntil]), [[true, r.urgentUntil!.toISOString()]]);
  });
  it("the same form sent twice at once makes one request and one hold", async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    const clientKey = randomUUID();
    const rs = await Promise.all([send(c, { urgent: true, clientKey }), send(c, { urgent: true, clientKey })]);
    assert.deepEqual(rs.map((r) => r.status), [201, 201]);
    assert.equal(rs[0].body.code, rs[1].body.code);
    assert.equal(await prisma.quote.count({ where: { customerId: c.userId, kind: "urgent_fee" } }), 1);
    assert.equal((await balanceOf(c.userId)).available, 70);
  });
  it("a subscriber with priority left pays no fee but gets the promise; without, pays", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    const had = (await balanceOf(c.userId)).available;
    const free = await createRequest(app, { urgent: true }, c);
    assert.deepEqual([free.urgent, free.priority, !!free.urgentUntil, (await feeOf(free.id)).length], [true, true, true, 0]);
    assert.equal((await balanceOf(c.userId)).available, had);
    await prisma.subscription.update({ where: { id: m.id }, data: { priorityUsed: 4 } });
    const paid = await createRequest(app, { urgent: true }, c);
    assert.deepEqual([paid.urgent, paid.priority, (await feeOf(paid.id)).length], [true, true, 1]);
    assert.equal((await balanceOf(c.userId)).available, had - 30);
  });
  it("a normal request is not urgent and costs nothing", async () => {
    const r = await createRequest(app);
    assert.deepEqual([r.urgent, r.urgentUntil, r.priority, (await feeOf(r.id)).length], [false, null, false, 0]);
  });
  it("presence tells the fee, the minutes and who is free now", async () => {
    await prisma.technicianPresence.updateMany({ data: { available: false } });
    await prisma.serviceRequest.updateMany({ where: { assigneeId: cast.t1.userId }, data: { status: "resolved" } });
    await prisma.technicianPresence.upsert({ where: { userId: cast.t1.userId }, create: { userId: cast.t1.userId, available: true, lastSeenAt: new Date() }, update: { available: true, lastSeenAt: new Date() } });
    assert.deepEqual([await onlineCount(), await freeNowCount()], [1, 1]);
    // one who owes more than the limit is online but can't take a request
    const debt = (change: number, reason: "direct_job_share" | "repayment") => prisma.techWalletEntry.create({ data: { technicianId: cast.t1.userId, change, reason } });
    await debt(-2_000_000, "direct_job_share");
    assert.deepEqual([await onlineCount(), await freeNowCount()], [1, 1]);
    await debt(-1, "direct_job_share");
    assert.deepEqual([await onlineCount(), await freeNowCount()], [1, 0]);
    await debt(2_000_001, "repayment");
    const r = await createRequest(app);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "assigned", assigneeId: cast.t1.userId } });
    assert.deepEqual([await onlineCount(), await freeNowCount()], [1, 0]);
    const p = (await request(app.getHttpServer()).get("/api/presence")).body;
    assert.deepEqual(Object.keys(p).sort(), ["creditToman", "freeNow", "officeClosedDays", "officeClosesEarly", "online", "urgentFeeCredits", "urgentMinutes", "visitFeeCredits"]);
    assert.deepEqual([p.urgentFeeCredits, p.urgentMinutes, p.visitFeeCredits], [30, 15, 50]);
    await prisma.technicianPresence.updateMany({ data: { available: false } });
  });
});
