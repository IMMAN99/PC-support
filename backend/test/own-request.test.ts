import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { makeApp, prisma, REMOTE_REQUEST, resetAll, resetRequests, withHumanCheck, ORIGIN, type Agent } from "./helpers.js";
import { jobCast, post } from "./job-helpers.js";
import { giveLot, staff, VALID_SHEBA } from "./money-helpers.js";

const OWN = "POLICY_DENIED:not-own-request", CREDITS = "POLICY_DENIED:not-own-credits";

describe("nobody handles their own request or credits", () => {
  let app: INestApplication, cast: Awaited<ReturnType<typeof jobCast>>;
  before(async () => { app = await makeApp(); await resetRequests(); await resetAll(); cast = await jobCast(app, "own"); });
  beforeEach(async () => { await prisma.serviceRequest.updateMany({ data: { status: "cancelled", closedAt: new Date() } }); });
  after(async () => { await app.close(); });

  const mine = async (a: Agent, extra: object = {}) => {
    const res = await withHumanCheck(a.post("/api/requests")).set("Origin", ORIGIN).send({ ...REMOTE_REQUEST, ...extra });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return prisma.serviceRequest.findUniqueOrThrow({ where: { code: res.body.code } });
  };
  const said = (r: { status: number; body: { message?: string } }) => [r.status, r.body.message];
  const status = async (id: string) => (await prisma.serviceRequest.findUniqueOrThrow({ where: { id } })).status;

  it("a technician can't take their own request; a colleague can", async () => {
    const r = await mine(cast.t1.agent);
    assert.deepEqual(said(await post(cast.t1.agent, `/api/queue/${r.id}/claim`)), [403, "OWN_REQUEST"]);
    assert.equal(await status(r.id), "new");
    assert.equal((await post(cast.t2.agent, `/api/queue/${r.id}/claim`)).status, 200);
  });

  it("staff can't take, cancel or close their own request as staff", async () => {
    const r = await mine(cast.md.agent);
    assert.deepEqual(said(await post(cast.md.agent, `/api/queue/${r.id}/claim`)), [403, OWN]);
    assert.deepEqual(said(await post(cast.md.agent, `/api/admin/requests/${r.id}/cancel`, { note: "بستن" })), [403, OWN]);
    assert.deepEqual(said(await post(cast.md.agent, `/api/requests/${r.id}/move`, { to: "cancelled", note: "بستن" })), [403, OWN]);
    assert.equal(await status(r.id), "new");
  });

  it("nobody can hand it to them", async () => {
    const remote = await mine(cast.t1.agent);
    assert.deepEqual(said(await post(cast.md.agent, `/api/admin/requests/${remote.id}/assign`, { technicianId: cast.t1.userId })), [409, "OWN_REQUEST"]);
    const visit = await mine(cast.t1.agent, { type: "onsite", category: "نصب ویندوز", visitChoice: "office" });
    assert.deepEqual(said(await post(cast.md.agent, `/api/admin/onsite/${visit.id}/assign`, { technicianId: cast.t1.userId })), [409, "OWN_REQUEST"]);
    await prisma.serviceRequest.update({ where: { id: visit.id }, data: { status: "appointment_scheduled", assigneeId: cast.t2.userId, appointmentKind: "office", appointmentAt: new Date(Date.now() + 5 * 86_400_000) } });
    assert.deepEqual(said(await post(cast.md.agent, `/api/admin/onsite/${visit.id}/swap`, { technicianId: cast.t1.userId })), [409, "OWN_REQUEST"]);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: visit.id } })).assigneeId, cast.t2.userId);
  });

  it("they can still cancel it as its customer", async () => {
    const r = await mine(cast.t1.agent);
    assert.equal((await post(cast.t1.agent, `/api/customer/requests/${r.code}/cancel`)).status, 200);
  });

  it("own credit correction: neither prepared nor approved by its customer, who isn't asked either", async () => {
    const body = { kind: "goodwill", credits: 5, reason: "تست" };
    assert.deepEqual(said(await post(cast.billing.agent, "/api/admin/adjustments", { ...body, userId: cast.billing.id })), [403, CREDITS]);
    const a = await post(cast.billing.agent, "/api/admin/adjustments", { ...body, userId: cast.finance.id });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.deepEqual(said(await post(cast.finance.agent, `/api/admin/adjustments/${a.body.id}/approve`)), [403, CREDITS]);
    const asked = (await prisma.staffMessage.findMany({ where: { kind: "adjustment_approve", target: a.body.id } })).map((m) => m.userId);
    assert.deepEqual(asked, [cast.md.id]);
    assert.equal(await prisma.creditLot.count({ where: { userId: cast.finance.id } }), 0);
  });

  it("own cash-out: not prepared, approved or paid by its customer", async () => {
    for (const [who, from, way] of [[cast.billing, "requested", "prepare"], [cast.finance, "prepared", "approve"], [cast.billing, "approved", "paid"]] as const) {
      const c = await prisma.cashout.create({ data: { userId: who.id, credits: 10, amountToman: 70_000, sheba: VALID_SHEBA, holderName: "x", status: from, preparedBy: "someone", approvedBy: "someone" } });
      assert.deepEqual(said(await post(who.agent, `/api/admin/cashouts/${c.id}/${way}`, { bankRef: "REF-1234" })), [403, CREDITS], way);
      assert.equal((await prisma.cashout.findUniqueOrThrow({ where: { id: c.id } })).status, from);
      await prisma.cashout.delete({ where: { id: c.id } });
    }
  });

  it("own cash-out or correction: not rejected by its customer either, whatever its state", async () => {
    for (const [who, from] of [[cast.billing, "prepared"], [cast.finance, "prepared"], [cast.finance, "approved"], [cast.md, "approved"]] as const) {
      const c = await prisma.cashout.create({ data: { userId: who.id, credits: 10, amountToman: 70_000, sheba: VALID_SHEBA, holderName: "x", status: from, preparedBy: "someone", approvedBy: "someone" } });
      assert.deepEqual(said(await post(who.agent, `/api/admin/cashouts/${c.id}/reject`, { reason: "تست رد" })), [403, CREDITS], from);
      assert.equal((await prisma.cashout.findUniqueOrThrow({ where: { id: c.id } })).status, from);
      await prisma.cashout.delete({ where: { id: c.id } });
    }
    const a = await prisma.creditAdjustment.create({ data: { userId: cast.finance.id, kind: "goodwill", credits: 5, reason: "تست", tomanPerCredit: 0, preparedBy: cast.billing.id } });
    assert.deepEqual(said(await post(cast.finance.agent, `/api/admin/adjustments/${a.id}/reject`, { reason: "تست رد" })), [403, CREDITS]);
  });

  it("the only city lead books a visit for themselves: the admins hear that it waits", async () => {
    const lead = await staff(app, "own-lead@example.test", ["city_lead"]);
    const r = await mine(lead.agent, { type: "onsite", category: "نصب ویندوز", visitChoice: "office" });
    const told = (await prisma.staffMessage.findMany({ where: { kind: "onsite_waiting", target: r.id } })).map((m) => m.userId);
    assert.deepEqual(told, [cast.md.id]);
  });

  it("a dispute they opened isn't theirs to decide", async () => {
    const r = await mine(cast.finance.agent);
    await giveLot(cast.finance.id, "purchase", 50, 7000);
    const q = await prisma.quote.create({ data: { requestId: r.id, kind: "job", technicianId: cast.t1.userId, customerId: cast.finance.id, listCredits: 30, credits: 30, status: "done", payMethod: "credits", doneAt: new Date() } });
    const d = await prisma.dispute.create({ data: { quoteId: q.id, reason: "کار درست نشد" } });
    for (const way of ["approve", "reject"]) assert.deepEqual(said(await post(cast.finance.agent, `/api/admin/disputes/${d.id}/${way}`, { note: "بررسی شد" })), [403, CREDITS]);
    assert.equal((await prisma.dispute.findUniqueOrThrow({ where: { id: d.id } })).status, "open");
  });
});
