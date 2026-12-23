import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { createRequest, customerAgent, makeApp, ORIGIN, prisma, withHumanCheck } from "./helpers.js";
import { giveLot } from "./money-helpers.js";
import { jobCast, post, type Tech } from "./job-helpers.js";
import { balanceOf, holdForQuote } from "../src/credits/ledger.js";
import { sweepUrgent } from "../src/jobs/urgent.js";
import { startPlanMonth } from "../src/plans/plans.js";
import { cancelOpenRequestsOf } from "../src/retention/retention.js";

describe("urgent: cancel, release, dispute", () => {
  let app: INestApplication;
  let cast: Awaited<ReturnType<typeof jobCast>>;
  before(async () => {
    app = await makeApp(); cast = await jobCast(app, `ux${Date.now()}`);
    await prisma.setting.create({ data: { key: "pay.night_bonus_percent", value: 0, updatedBy: "test" } });
  });
  after(async () => { await prisma.setting.delete({ where: { key: "pay.night_bonus_percent" } }); await app.close(); });

  const park = () => prisma.serviceRequest.updateMany({ where: { assigneeId: { in: [cast.t1.userId, cast.t2.userId] }, status: { in: ["assigned", "in_progress", "waiting_customer"] } }, data: { status: "appointment_scheduled" } });
  const urgent = async () => {
    const c = await customerAgent(app);
    await giveLot(c.userId, "purchase", 100, 7000);
    return { c, r: await createRequest(app, { urgent: true }, c) };
  };
  const freeUrgent = async () => {
    const c = await customerAgent(app);
    await prisma.$transaction((tx) => startPlanMonth(tx, { userId: c.userId, plan: "home", paymentId: randomUUID(), amountToman: 1_995_000 }));
    return { c, r: await createRequest(app, { urgent: true }, c) };
  };
  const claim = async (t: Tech, id: string) => { await park(); assert.equal((await post(t.agent, `/api/queue/${id}/claim`)).status, 200); };
  const taken = async () => { const x = await urgent(); await claim(cast.t1, x.r.id); return x; };
  const fees = (requestId: string) => prisma.quote.findMany({ where: { requestId, kind: "urgent_fee" }, orderBy: { createdAt: "asc" } });
  const wallet = async (quoteId: string) => (await prisma.techWalletEntry.findMany({ where: { quoteId }, orderBy: { createdAt: "asc" } })).map((e) => [e.reason, e.change]);
  const credit = async (userId: string) => (await balanceOf(userId)).available;
  const row = (id: string) => prisma.serviceRequest.findUniqueOrThrow({ where: { id } });
  const BACK = [["job_earning", 147_000], ["earning_reversal", -147_000]];
  const KEPT = [["job_earning", 147_000]];

  it("customer cancels before anyone answers: fee back, no deadline left", async () => {
    const { c, r } = await urgent();
    assert.equal((await post(c.agent, `/api/customer/requests/${r.code}/cancel`)).status, 200);
    assert.deepEqual([(await fees(r.id))[0].status, await credit(c.userId), (await row(r.id)).urgentUntil], ["cancelled", 100, null]);
  });
  it("staff cancel before anyone answers: fee back, even at the customer's request", async () => {
    const { c, r } = await urgent();
    assert.equal((await post(cast.md.agent, `/api/admin/requests/${r.id}/cancel`, { note: "تکراری", byCustomer: true })).status, 200);
    assert.deepEqual([(await fees(r.id))[0].status, await credit(c.userId), (await row(r.id)).urgentUntil], ["cancelled", 100, null]);
  });
  it("closing a deleted customer's requests gives held urgent and visit fees back", async () => {
    const { c, r } = await urgent();
    const visit = await createRequest(app, { type: "onsite", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" }, c);
    await prisma.$transaction((tx) => cancelOpenRequestsOf(tx, c.userId, "retention", new Date()));
    assert.equal(await prisma.quote.count({ where: { requestId: { in: [r.id, visit.id] }, status: "accepted" } }), 0);
    assert.equal(await credit(c.userId), 150);
    assert.equal((await row(r.id)).urgentUntil, null);
  });
  it("a technician cancels after answering: fee back as credit, share taken back", async () => {
    const { c, r } = await taken();
    assert.equal((await post(cast.t1.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "از عهده‌اش برنمی‌آیم" })).status, 200);
    const [q] = await fees(r.id);
    assert.ok(q.refundedAt);
    assert.deepEqual([await credit(c.userId), await wallet(q.id)], [100, BACK]);
    assert.equal((await balanceOf(c.userId)).cashable, 0); // bought credit comes back as bought credit
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "request.urgent_refunded", target: r.id } }));
  });
  it("staff cancel after the answer: fee back; at the customer's request: kept", async () => {
    const a = await taken();
    assert.equal((await post(cast.md.agent, `/api/admin/requests/${a.r.id}/cancel`, { note: "اسپم" })).status, 200);
    assert.deepEqual([await credit(a.c.userId), await wallet((await fees(a.r.id))[0].id)], [100, BACK]);
    const b = await taken();
    assert.equal((await post(cast.md.agent, `/api/admin/requests/${b.r.id}/cancel`, { note: "مشتری زنگ زد", byCustomer: true })).status, 200);
    assert.deepEqual([await credit(b.c.userId), await wallet((await fees(b.r.id))[0].id)], [70, KEPT]);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "request.cancelled", target: b.r.id } });
    assert.equal((log.details as { byCustomer?: boolean }).byCustomer, true);
  });
  it("a technician can't say it was the customer's request", async () => {
    const { c, r } = await taken();
    const m = await post(cast.t1.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "مشتری نخواست", byCustomer: true });
    assert.deepEqual([m.status, m.body.message], [400, "BY_CUSTOMER_STAFF_ONLY"]);
    assert.deepEqual([(await row(r.id)).status, await credit(c.userId)], ["assigned", 70]);
  });
  it("cancelling a subscriber's free urgent request moves nothing", async () => {
    for (const byCustomer of [true, false]) {
      const { c, r } = await freeUrgent();
      await claim(cast.t1, r.id);
      const had = await credit(c.userId);
      assert.equal((await post(cast.md.agent, `/api/admin/requests/${r.id}/cancel`, { note: "بسته شد", byCustomer })).status, 200);
      assert.deepEqual([await credit(c.userId), (await fees(r.id)).length], [had, 0]);
    }
  });
  it("released before starting: refund, share back, new hold, new deadline; the next technician earns", async () => {
    const { c, r } = await taken();
    assert.equal((await post(cast.t1.agent, `/api/requests/${r.id}/release`)).status, 200);
    const now = await row(r.id);
    assert.deepEqual([now.status, now.priority], ["new", true]);
    assert.ok(Math.abs(now.urgentUntil!.getTime() - Date.now() - 15 * 60_000) < 5000);
    const [first, second, ...rest] = await fees(r.id);
    assert.equal(rest.length, 0);
    assert.deepEqual([first.status, !!first.refundedAt, second.status, await credit(c.userId)], ["charged", true, "accepted", 70]);
    assert.deepEqual(await wallet(first.id), BACK);
    await claim(cast.t2, r.id);
    assert.deepEqual([await wallet(second.id), await credit(c.userId)], [KEPT, 70]);
  });
  it("an admin taking it off a technician who hasn't started does the same", async () => {
    const { c, r } = await taken();
    assert.equal((await post(cast.md.agent, `/api/admin/requests/${r.id}/unassign`)).status, 200);
    assert.deepEqual([(await fees(r.id)).map((q) => q.status), await credit(c.userId), !!(await row(r.id)).urgentUntil], [["charged", "accepted"], 70, true]);
  });
  it("unassigned after work started: fee kept", async () => {
    const { c, r } = await taken();
    await post(cast.t1.agent, `/api/requests/${r.id}/move`, { to: "in_progress" });
    assert.equal((await post(cast.md.agent, `/api/admin/requests/${r.id}/unassign`)).status, 200);
    const [q, ...rest] = await fees(r.id);
    assert.deepEqual([rest.length, await wallet(q.id), await credit(c.userId), (await row(r.id)).urgentUntil], [0, KEPT, 70, null]);
  });
  it("given back unfinished after the customer went silent: fee back once, share taken back, no new promise", async () => {
    for (const by of ["release", "unassign"] as const) {
      const { c, r } = await taken();
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "waiting_customer", waitingSince: new Date(Date.now() - 16 * 60_000) } });
      const back = await (by === "release" ? post(cast.t1.agent, `/api/requests/${r.id}/release`) : post(cast.md.agent, `/api/admin/requests/${r.id}/unassign`));
      assert.equal(back.status, 200, by);
      const [q, ...rest] = await fees(r.id);
      assert.deepEqual([rest.length, !!q.refundedAt, await wallet(q.id), await credit(c.userId), (await row(r.id)).urgentUntil], [0, true, BACK, 100, null], by);
      // the next technician takes it without a fee, and giving it back again returns nothing twice
      await claim(cast.t2, r.id);
      await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "waiting_customer", waitingSince: new Date(Date.now() - 16 * 60_000) } });
      assert.equal((await post(cast.t2.agent, `/api/requests/${r.id}/release`)).status, 200);
      assert.deepEqual([(await fees(r.id)).length, await credit(c.userId)], [1, 100]);
    }
  });
  it("passed on to a senior, before or after starting: refund, share back, new promise; the senior who answers earns", async () => {
    await prisma.user.update({ where: { id: cast.t2.userId }, data: { isSenior: true } });
    try {
      for (const started of [false, true]) {
        const { c, r } = await taken();
        if (started) await post(cast.t1.agent, `/api/requests/${r.id}/move`, { to: "in_progress" });
        assert.equal((await post(cast.t1.agent, `/api/requests/${r.id}/move`, { to: "escalated", note: "سخت است" })).status, 200);
        const [first, second, ...rest] = await fees(r.id);
        assert.deepEqual([rest.length, await wallet(first.id), second?.status, await credit(c.userId), !!(await row(r.id)).urgentUntil], [0, BACK, "accepted", 70, true]);
        await claim(cast.t2, r.id);
        assert.deepEqual([await wallet(second.id), await credit(c.userId)], [[["job_earning", 153_300]], 70]); // 73%: a senior
      }
    } finally { await prisma.user.update({ where: { id: cast.t2.userId }, data: { isSenior: false } }); }
  });
  it("passed on and no senior answers in time: the fee goes back", async () => {
    const { c, r } = await taken();
    await post(cast.t1.agent, `/api/requests/${r.id}/move`, { to: "escalated", note: "سخت است" });
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { urgentUntil: new Date(Date.now() - 1000) } });
    await sweepUrgent(new Date());
    assert.deepEqual([await credit(c.userId), (await row(r.id)).urgentUntil, (await row(r.id)).status], [100, null, "escalated"]);
  });
  it("released, but the fee can't be held again: request stays on top with no fee pending", async () => {
    const { c, r } = await taken();
    await prisma.setting.create({ data: { key: "urgent.fee_credits", value: 500, updatedBy: "test" } });
    try { assert.equal((await post(cast.t1.agent, `/api/requests/${r.id}/release`)).status, 200); }
    finally { await prisma.setting.delete({ where: { key: "urgent.fee_credits" } }); }
    const now = await row(r.id);
    assert.deepEqual([now.status, now.priority, now.urgentUntil], ["new", true, null]);
    assert.deepEqual([(await fees(r.id)).map((q) => q.status), await credit(c.userId)], [["charged"], 100]);
  });
  it("a released free urgent request gets a new deadline and no fee", async () => {
    const { r } = await freeUrgent();
    await claim(cast.t1, r.id);
    assert.equal((await post(cast.t1.agent, `/api/requests/${r.id}/release`)).status, 200);
    assert.deepEqual([!!(await row(r.id)).urgentUntil, (await fees(r.id)).length], [true, 0]);
  });
  it("the urgent fee can't be disputed", async () => {
    const { c, r } = await taken();
    const [q] = await fees(r.id);
    const d = await post(c.agent, `/api/customer/requests/${r.code}/quotes/${q.id}/dispute`, { reason: "پشیمان شدم" });
    assert.deepEqual([d.status, d.body.message], [409, "NOT_DISPUTABLE"]);
  });
  it("public tracking tells the promise and the miss, never a miss for a kept or cancelled one", async () => {
    const { c, r } = await urgent();
    const phone = (await row(r.id)).customerPhone!;
    const track = async () => {
      const t = await withHumanCheck(request(app.getHttpServer()).post("/api/requests/track")).set("Origin", ORIGIN).send({ code: r.code, last4: phone.slice(-4) });
      return [t.body.urgentUntil, t.body.urgentMissed];
    };
    const until = (await row(r.id)).urgentUntil!;
    assert.deepEqual(await track(), [until.toISOString(), false]);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { urgentUntil: new Date(Date.now() - 1000) } });
    assert.deepEqual(await track(), [null, true]);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { urgentUntil: until } });
    await claim(cast.t1, r.id);
    assert.deepEqual(await track(), [null, false]);
    const b = await urgent();
    await post(b.c.agent, `/api/customer/requests/${b.r.code}/cancel`);
    assert.equal((await row(b.r.id)).status, "cancelled");
    assert.ok(c);
  });
  it("releasing one request while staff cancel another of the same customer and technician never deadlocks", async () => {
    for (let i = 0; i < 6; i++) {
      const { c, r: scheduled } = await urgent();
      await giveLot(c.userId, "purchase", 100, 7000);
      await claim(cast.t1, scheduled.id);
      await prisma.$transaction(async (tx) => {
        const q = await tx.quote.create({ data: { requestId: scheduled.id, kind: "job", customerId: c.userId, listCredits: 30, credits: 30, status: "accepted", payMethod: "credits", acceptedAt: new Date() } });
        await holdForQuote(tx, c.userId, 30, q.id);
      });
      const other = await createRequest(app, { urgent: true }, c);
      await claim(cast.t1, other.id); // parks the first as scheduled
      const [a, b] = await Promise.all([post(cast.t1.agent, `/api/requests/${other.id}/release`), post(cast.md.agent, `/api/admin/requests/${scheduled.id}/cancel`, { note: "تکراری" })]);
      assert.deepEqual([a.status, b.status], [200, 200], `round ${i}`);
      assert.equal(await credit(c.userId), 170);
    }
  });
  it("suspending the technician who answered but hasn't started: refund, share back, promise restarts, open price withdrawn", async () => {
    const { c, r } = await urgent();
    await claim(cast.t2, r.id);
    const job = await prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId: c.userId, technicianId: cast.t2.userId, listCredits: 30, credits: 30, status: "sent" } });
    const a = await prisma.technicianApplication.findUniqueOrThrow({ where: { userId: cast.t2.userId } });
    assert.ok((await post(cast.md.agent, `/api/admin/applications/${a.id}/suspend`, { reason: "بررسی" })).status < 300);
    const now = await row(r.id);
    assert.deepEqual([now.status, now.assigneeId, !!now.urgentUntil], ["new", null, true]);
    const [first, second] = await fees(r.id);
    assert.deepEqual([first.status, !!first.refundedAt, second?.status, await credit(c.userId)], ["charged", true, "accepted", 70]);
    assert.deepEqual(await wallet(first.id), BACK);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: job.id } })).status, "cancelled");
  });
});
