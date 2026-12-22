import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { createRequest, customerAgent, makeApp, prisma } from "./helpers.js";
import { giveLot } from "./money-helpers.js";
import { jobCast, post } from "./job-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";
import { startPlanMonth } from "../src/plans/plans.js";
import { sweepUrgent } from "../src/jobs/urgent.js";

const MIN = 60_000;
describe("urgent: claim and miss", () => {
  let app: INestApplication;
  let cast: Awaited<ReturnType<typeof jobCast>>;
  before(async () => {
    app = await makeApp(); cast = await jobCast(app, `ul${Date.now()}`);
    await prisma.setting.create({ data: { key: "pay.night_bonus_percent", value: 0, updatedBy: "test" } }); // the clock must not change the sums
  });
  after(async () => { await prisma.setting.delete({ where: { key: "pay.night_bonus_percent" } }); await app.close(); });

  const urgent = async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    const r = await createRequest(app, { urgent: true }, c);
    await prisma.serviceRequest.updateMany({ where: { assigneeId: { in: [cast.t1.userId, cast.t2.userId] } }, data: { status: "appointment_scheduled" } }); // one active request each (A-25)
    return { c, r };
  };
  const expire = (id: string) => prisma.serviceRequest.update({ where: { id }, data: { urgentUntil: new Date(Date.now() - MIN) } });
  const fee = (requestId: string) => prisma.quote.findFirstOrThrow({ where: { requestId, kind: "urgent_fee" } });
  const earned = (quoteId: string) => prisma.techWalletEntry.findMany({ where: { quoteId } });
  const row = (id: string) => prisma.serviceRequest.findUniqueOrThrow({ where: { id } });

  it("in-time claim charges once and earns 70%", async () => {
    const { c, r } = await urgent();
    assert.equal((await post(cast.t1.agent, `/api/queue/${r.id}/claim`)).status, 200);
    const q = await fee(r.id);
    assert.deepEqual([q.status, q.chargedBy, q.technicianId], ["charged", "urgent", cast.t1.userId]);
    assert.deepEqual((await earned(q.id)).map((e) => [e.technicianId, e.reason, e.change]), [[cast.t1.userId, "job_earning", 147_000]]);
    assert.equal((await balanceOf(c.userId)).available, 70);
    assert.equal((await row(r.id)).urgentUntil, null);
  });
  it("an admin assigning in time charges too, for the assigned technician", async () => {
    const { r } = await urgent();
    assert.equal((await post(cast.md.agent, `/api/admin/requests/${r.id}/assign`, { technicianId: cast.t2.userId })).status, 200);
    const q = await fee(r.id);
    assert.deepEqual([q.status, q.technicianId, (await earned(q.id))[0].change], ["charged", cast.t2.userId, 147_000]);
  });
  it("a late claim gives the fee back and still gets the request", async () => {
    const { c, r } = await urgent();
    await expire(r.id);
    assert.equal((await post(cast.t1.agent, `/api/queue/${r.id}/claim`)).status, 200);
    const q = await fee(r.id);
    assert.deepEqual([q.status, (await earned(q.id)).length, (await balanceOf(c.userId)).available], ["cancelled", 0, 100]);
    assert.deepEqual([(await row(r.id)).status, (await row(r.id)).urgentUntil], ["assigned", null]);
  });
  it("the sweep returns a missed fee once and keeps the request on top", async () => {
    const { c, r } = await urgent();
    const early = await urgent();
    await expire(r.id);
    assert.equal(await sweepUrgent(new Date()), 1);
    assert.equal(await sweepUrgent(new Date()), 0);
    assert.deepEqual([(await fee(r.id)).status, (await balanceOf(c.userId)).available], ["cancelled", 100]);
    assert.deepEqual([(await row(r.id)).priority, (await row(r.id)).urgent, (await row(r.id)).urgentUntil], [true, true, null]);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "request.urgent_missed", target: r.id } }));
    assert.equal((await fee(early.r.id)).status, "accepted", "before its deadline: untouched");
  });
  it("a claim and the sweep at once after the deadline: given back once, never charged", async () => {
    for (let i = 0; i < 5; i++) {
      const { c, r } = await urgent();
      await expire(r.id);
      const [claim] = await Promise.all([post(cast.t1.agent, `/api/queue/${r.id}/claim`), sweepUrgent(new Date())]);
      assert.equal(claim.status, 200);
      const q = await fee(r.id);
      assert.deepEqual([q.status, (await earned(q.id)).length, (await balanceOf(c.userId)).available], ["cancelled", 0, 100]);
      assert.equal(await prisma.ledgerEntry.count({ where: { quoteId: q.id, reason: "job_release" } }), 1);
    }
  });
  it("two technicians claiming at once: one charge, one earning, for the winner", async () => {
    const { c, r } = await urgent();
    const rs = await Promise.all([post(cast.t1.agent, `/api/queue/${r.id}/claim`), post(cast.t2.agent, `/api/queue/${r.id}/claim`)]);
    assert.deepEqual(rs.map((x) => x.status).sort(), [200, 409]);
    const q = await fee(r.id);
    const winner = rs[0].status === 200 ? cast.t1.userId : cast.t2.userId;
    assert.deepEqual((await earned(q.id)).map((e) => e.technicianId), [winner]);
    assert.equal((await balanceOf(c.userId)).available, 70);
  });
  it("the sweep clears a free subscriber's deadline without touching credits", async () => {
    const c = await customerAgent(app);
    await prisma.$transaction((tx) => startPlanMonth(tx, { userId: c.userId, plan: "home", paymentId: randomUUID(), amountToman: 1_995_000 }));
    const r = await createRequest(app, { urgent: true }, c);
    const had = (await balanceOf(c.userId)).available;
    await expire(r.id);
    await sweepUrgent(new Date());
    assert.deepEqual([(await row(r.id)).urgentUntil, (await balanceOf(c.userId)).available], [null, had]);
  });
});
