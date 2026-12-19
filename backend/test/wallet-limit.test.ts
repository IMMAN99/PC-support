import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, createRequest, makeApp, prisma, resetAll, resetRequests } from "./helpers.js";
import { claimedRequest, jobCast, post, type Tech } from "./job-helpers.js";
import { lockWallet } from "../src/wallet/wallet.js";

describe("debt limit stops new jobs", () => {
  let app: INestApplication;
  let t1: Tech, t2: Tech, md: { agent: Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, t2, md } = await jobCast(app, "wl"));
  });
  after(async () => { await app.close(); });

  const owe = (technicianId: string, toman: number) => prisma.techWalletEntry.create({ data: { technicianId, change: -toman, reason: "direct_job_share" } });
  const fresh = async (extra: Record<string, unknown> = {}) => createRequest(app, extra);

  it("owing exactly 2,000,000 does not block a claim", async () => {
    await owe(t1.userId, 2_000_000);
    const r = await fresh();
    assert.equal((await post(t1.agent, `/api/queue/${r.id}/claim`)).status, 200);
  });
  it("a current job continues past the limit", async () => {
    await owe(t1.userId, 1);
    const mine = await prisma.serviceRequest.findFirstOrThrow({ where: { assigneeId: t1.userId, status: "assigned" } });
    assert.equal((await post(t1.agent, `/api/requests/${mine.id}/move`, { to: "in_progress" })).status, 200);
    await prisma.serviceRequest.update({ where: { id: mine.id }, data: { status: "appointment_scheduled" } });
  });
  it("owing 2,000,001 blocks claim", async () => {
    const r = await fresh();
    const c = await post(t1.agent, `/api/queue/${r.id}/claim`);
    assert.deepEqual([c.status, c.body.message], [409, "DEBT_LIMIT"]);
  });
  it("queue says debtLimitReached", async () => {
    assert.equal((await t1.agent.get("/api/queue")).body.debtLimitReached, true);
    assert.equal((await t2.agent.get("/api/queue")).body.debtLimitReached, false);
  });
  it("admin assign to a blocked technician → DEBT_LIMIT", async () => {
    const r = await fresh();
    const a = await post(md.agent, `/api/admin/requests/${r.id}/assign`, { technicianId: t1.userId });
    assert.deepEqual([a.status, a.body.message], [409, "DEBT_LIMIT"]);
  });
  it("onsite assign too", async () => {
    const r = await fresh({ type: "onsite", category: "نصب ویندوز", description: "نصب ویندوز", visitChoice: "office" });
    const a = await post(md.agent, `/api/admin/onsite/${r.id}/assign`, { technicianId: t1.userId });
    assert.deepEqual([a.status, a.body.message], [409, "DEBT_LIMIT"]);
  });
  it("a claim waits for the wallet lock and sees a debt written under it", async () => {
    const r = await fresh();
    let release!: () => void;
    const held = new Promise<void>((ok) => { release = ok; });
    let locked!: () => void;
    const isLocked = new Promise<void>((ok) => { locked = ok; });
    const writer = prisma.$transaction(async (tx) => {
      await lockWallet(tx, t2.userId);
      await tx.techWalletEntry.create({ data: { technicianId: t2.userId, change: -2_500_000, reason: "direct_job_share" } });
      locked();
      await held;
    }, { timeout: 20_000 });
    await isLocked;
    const claim = post(t2.agent, `/api/queue/${r.id}/claim`);
    setTimeout(release, 300);
    const [c] = await Promise.all([claim, writer]);
    assert.deepEqual([c.status, c.body.message], [409, "DEBT_LIMIT"]);
    await prisma.techWalletEntry.create({ data: { technicianId: t2.userId, change: 2_500_000, reason: "repayment" } });
  });
  it("swapping a scheduled visit to a blocked technician → DEBT_LIMIT", async () => {
    const r = await fresh({ type: "onsite", category: "نصب ویندوز", description: "نصب ویندوز", visitChoice: "office" });
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "appointment_scheduled", assigneeId: t2.userId, appointmentAt: new Date(Date.now() + 86_400_000), appointmentKind: "office" } });
    const a = await post(md.agent, `/api/admin/onsite/${r.id}/swap`, { technicianId: t1.userId });
    assert.deepEqual([a.status, a.body.message], [409, "DEBT_LIMIT"]);
  });
  it("paying back below the limit unblocks", async () => {
    await prisma.techWalletEntry.create({ data: { technicianId: t1.userId, change: 1, reason: "repayment" } });
    const { request } = await claimedRequest(app, t1);
    assert.ok(request.id);
  });
});
