import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, makeApp, makeInside, ORIGIN, prisma, resetAll, resetRequests, withHumanCheck } from "./helpers.js";
import { jobCast, post, priceId, type Tech, WINDOWS } from "./job-helpers.js";
import { giveLot } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";

const VISIT = { type: "onsite", name: "مشتری حضوری", category: "نصب ویندوز", description: "نصب ویندوز", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" };

describe("in-person visit fee", () => {
  let app: INestApplication;
  let t1: Tech, md: { agent: import("./helpers.js").Agent; id: string };
  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    ({ t1, md } = await jobCast(app, "jv"));
  });
  after(async () => { await app.close(); });

  async function book(credits: number, extra: Record<string, unknown> = {}) {
    const c = await customerAgent(app);
    if (credits) await giveLot(c.userId, "purchase", credits, 7000);
    const res = await withHumanCheck(c.agent.post("/api/requests")).set("Origin", ORIGIN).send({ ...VISIT, ...extra });
    return { c, res };
  }
  /** `at`: minutes from now to the appointment; null = no appointment. */
  async function bookedAndClaimed(at: number | null = -5) {
    const { c, res } = await book(100);
    const r = await prisma.serviceRequest.findUniqueOrThrow({ where: { code: res.body.code } });
    await prisma.serviceRequest.updateMany({ where: { assigneeId: t1.userId, status: { in: ["assigned", "in_progress", "waiting_customer"] } }, data: { status: "appointment_scheduled" } });
    assert.equal((await post(t1.agent, `/api/queue/${r.id}/claim`)).status, 200);
    if (at !== null) await prisma.serviceRequest.update({ where: { id: r.id }, data: { appointmentAt: new Date(Date.now() + at * 60_000) } });
    const fee = await prisma.quote.findFirstOrThrow({ where: { requestId: r.id, kind: "visit_fee" } });
    return { c, r, fee };
  }

  it("booking a technician visit holds 50 credits", async () => {
    const { c, res } = await book(100);
    assert.equal(res.status, 201);
    assert.deepEqual(await balanceOf(c.userId), { available: 50, cashable: 0, held: 0, heldForJobs: 50 });
    const fee = await prisma.quote.findFirstOrThrow({ where: { request: { code: res.body.code }, kind: "visit_fee" } });
    assert.deepEqual([fee.status, fee.credits, fee.payMethod], ["accepted", 50, "credits"]);
  });
  it("booking without enough credit is refused and creates no request", async () => {
    const { c, res } = await book(20);
    assert.deepEqual([res.status, res.body.message], [409, "NOT_ENOUGH_CREDITS"]);
    assert.equal(await prisma.serviceRequest.count({ where: { customerId: c.userId } }), 0);
  });
  it("office booking holds nothing", async () => {
    const { c, res } = await book(0, { visitChoice: "office", address: undefined });
    assert.equal(res.status, 201);
    assert.equal(await prisma.quote.count({ where: { customerId: c.userId } }), 0);
  });
  it("visit happened charges the fee once", async () => {
    const { r, fee } = await bookedAndClaimed();
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/visit/happened`)).status, 200);
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/visit/happened`)).body.message, "NO_VISIT_FEE");
    const q = await prisma.quote.findUniqueOrThrow({ where: { id: fee.id } });
    assert.deepEqual([q.status, q.chargedBy], ["charged", "visit"]);
  });
  it("an owner inside the technician's account can't have the technician paid", async () => {
    const { r, fee } = await bookedAndClaimed();
    await prisma.user.update({ where: { id: md.id }, data: { isOwner: true } });
    await makeInside(t1.userId, md.id);
    try {
      const tries = [await post(t1.agent, `/api/requests/${r.id}/visit/happened`), await post(t1.agent, `/api/requests/${r.id}/visit/no-show`, { reason: "کسی در خانه نبود" }),
        await post(t1.agent, `/api/requests/${r.id}/quote`, { priceItemId: await priceId(WINDOWS) })];
      for (const x of tries) assert.deepEqual([x.status, x.body.message], [403, "INSIDE_CLOSED"]);
      assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: fee.id } })).status, "accepted");
    } finally { // the technician's own sign-in again, for the tests below
      await prisma.session.updateMany({ where: { userId: t1.userId }, data: { impersonatedBy: null } });
      await prisma.user.update({ where: { id: md.id }, data: { isOwner: false } });
    }
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/visit/happened`)).status, 200);
  });
  it("no appointment, or one that is still ahead: the fee can't be charged in any way", async () => {
    for (const at of [null, 60]) {
      const { r, fee } = await bookedAndClaimed(at);
      const tries = [await post(t1.agent, `/api/requests/${r.id}/visit/happened`), await post(t1.agent, `/api/requests/${r.id}/visit/no-show`, { reason: "کسی در خانه نبود" }),
        await post(t1.agent, `/api/requests/${r.id}/quote`, { priceItemId: await priceId(WINDOWS) })];
      for (const x of tries) assert.deepEqual([x.status, x.body.message], [409, "VISIT_NOT_DUE"]);
      assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: fee.id } })).status, "accepted");
      assert.equal(await prisma.techWalletEntry.count({ where: { quoteId: fee.id } }), 0);
    }
  });
  it("no-show needs a reason and charges the fee", async () => {
    const { c, r, fee } = await bookedAndClaimed();
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/visit/no-show`, {})).status, 400);
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/visit/no-show`, { reason: "کسی در خانه نبود" })).status, 200);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: fee.id } })).status, "charged");
    assert.deepEqual(await balanceOf(c.userId), { available: 50, cashable: 0, held: 0, heldForJobs: 0 });
    assert.equal(await prisma.auditLog.count({ where: { action: "job.no_show", target: r.id } }), 1);
  });
  it("sending an on-site quote charges the visit fee", async () => {
    const { r, fee } = await bookedAndClaimed();
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/quote`, { priceItemId: await priceId(WINDOWS) })).status, 201);
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: fee.id } })).status, "charged");
  });
  it("customer cancel before assignment gives the fee back", async () => {
    const { c, res } = await book(100);
    assert.equal((await post(c.agent, `/api/customer/requests/${res.body.code}/cancel`)).status, 200);
    assert.deepEqual(await balanceOf(c.userId), { available: 100, cashable: 0, held: 0, heldForJobs: 0 });
  });
  it("staff cancel gives the fee back", async () => {
    const { c, r } = await bookedAndClaimed();
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "مشتری تماس گرفت" })).status, 200);
    assert.equal((await balanceOf(c.userId)).available, 100);
  });
  it("resolve is refused while the visit fee is still held", async () => {
    const { r } = await bookedAndClaimed();
    await post(t1.agent, `/api/requests/${r.id}/move`, { to: "in_progress" });
    const res = await post(t1.agent, `/api/requests/${r.id}/move`, { to: "resolved", note: "تمام" });
    assert.deepEqual([res.status, res.body.message], [409, "VISIT_FEE_OPEN"]);
  });
  it("visit marks work only on an open request", async () => {
    const { r } = await bookedAndClaimed();
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "resolved" } });
    assert.equal((await post(t1.agent, `/api/requests/${r.id}/visit/happened`)).body.message, "REQUEST_NOT_ACTIVE");
  });
  it("visit fee can be disputed after charge", async () => {
    const { c, r, fee } = await bookedAndClaimed();
    await post(t1.agent, `/api/requests/${r.id}/visit/happened`);
    assert.equal((await post(c.agent, `/api/customer/requests/${r.code}/quotes/${fee.id}/dispute`, { reason: "کارشناس نیامد" })).status, 201);
    void md;
  });
});
