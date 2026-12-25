import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, approvedTechnician, type Agent, makeApp, ORIGIN, prisma, resetAll, resetRequests } from "./helpers.js";

const DAY = 86_400_000;
let seq = 0;

describe("in-person visits endpoints", () => {
  let app: INestApplication;
  let md: Agent, lead: Agent, dispatcher: Agent;
  let tech: string;
  const req = (data: Record<string, unknown>) => prisma.serviceRequest.create({ data: {
    code: `ON-${++seq}`, type: "onsite", category: "ارتقای رم", description: "لپ‌تاپ کند است", customerName: "مشتری", customerPhone: "09121112233",
    address: "تهران، ونک", visitChoice: "visit",
    quotes: { create: { kind: "visit_fee", listCredits: 50, credits: 50, status: "accepted" } }, ...data } }); // booked with its visit cost held

  before(async () => {
    app = await makeApp();
    await resetAll();
    await resetRequests();
    md = (await adminWithTotp(app, "on-md@example.test")).agent;
    lead = (await adminWithTotp(app, "on-lead@example.test")).agent;
    dispatcher = (await adminWithTotp(app, "on-disp@example.test")).agent;
    for (const [email, role] of [["on-lead@example.test", "city_lead"], ["on-disp@example.test", "dispatcher"]] as const) {
      const id = (await prisma.user.findUniqueOrThrow({ where: { email } })).id;
      await prisma.staffRoleGrant.deleteMany({ where: { userId: id } });
      await prisma.staffRoleGrant.create({ data: { userId: id, role, grantedBy: "test", reason: "test" } });
    }
    tech = (await approvedTechnician(app, md, "on-tech@example.test")).userId;
    await prisma.technicianProfile.upsert({ where: { userId: tech }, update: { onSite: true, serviceArea: "شمال تهران" }, create: { userId: tech, onSite: true, serviceArea: "شمال تهران" } });
  });
  after(async () => { await app.close(); });

  it("city lead lists only in-person, with the text and without the phone", async () => {
    await resetRequests();
    const open = await req({});
    await req({ type: "remote" });
    await req({ status: "resolved", closedAt: new Date(Date.now() - 8 * DAY) });
    const recent = await req({ status: "cancelled", closedAt: new Date(Date.now() - 2 * DAY) });
    const res = await lead.get("/api/admin/onsite");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.map((r: { id: string }) => r.id).sort(), [open.id, recent.id].sort());
    const row = res.body.find((r: { id: string }) => r.id === open.id);
    assert.equal(row.description, "لپ‌تاپ کند است");
    assert.equal(row.address, "تهران، ونک");
    assert.ok(!("customerPhone" in row));
    assert.ok(!JSON.stringify(res.body).includes("09121112233"));
  });

  it("erased request lists", async () => {
    await resetRequests();
    await req({ customerName: null, address: null, personalDataErasedAt: new Date() });
    const res = await lead.get("/api/admin/onsite");
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 1);
  });

  it("technicians list only on-site people, with their area", async () => {
    const res = await lead.get("/api/admin/onsite/technicians");
    assert.equal(res.status, 200);
    const t = res.body.find((x: { id: string }) => x.id === tech);
    assert.equal(t.serviceArea, "شمال تهران");
  });

  it("city lead assigns, schedules, swaps-refused-same, unassign before time", async () => {
    await resetRequests();
    const r = await req({});
    const a = await lead.post(`/api/admin/onsite/${r.id}/assign`).set("Origin", ORIGIN).send({ technicianId: tech });
    assert.deepEqual([a.status, a.body.status], [200, "assigned"]);
    const at = new Date(Date.now() + DAY).toISOString();
    const s = await lead.post(`/api/admin/onsite/${r.id}/schedule`).set("Origin", ORIGIN).send({ at });
    assert.deepEqual([s.status, s.body.status], [200, "appointment_scheduled"]);
    const w = await lead.post(`/api/admin/onsite/${r.id}/swap`).set("Origin", ORIGIN).send({ technicianId: tech });
    assert.deepEqual([w.status, w.body.message], [409, "SAME_TECHNICIAN"]);
    const r2 = await req({});
    await lead.post(`/api/admin/onsite/${r2.id}/assign`).set("Origin", ORIGIN).send({ technicianId: tech });
    const u = await lead.post(`/api/admin/onsite/${r2.id}/unassign`).set("Origin", ORIGIN).send({});
    assert.deepEqual([u.status, u.body.status], [200, "new"]);
  });

  it("missing body fields → 400", async () => {
    const r = await req({});
    assert.equal((await lead.post(`/api/admin/onsite/${r.id}/assign`).set("Origin", ORIGIN).send({})).body.message, "TECHNICIAN_REQUIRED");
    assert.equal((await lead.post(`/api/admin/onsite/${r.id}/schedule`).set("Origin", ORIGIN).send({})).body.message, "AT_REQUIRED");
  });

  it("remote id is 404 even for md", async () => {
    const remote = await req({ type: "remote" });
    for (const [path, body] of [["assign", { technicianId: tech }], ["unassign", {}], ["swap", { technicianId: tech }], ["schedule", { at: new Date(Date.now() + DAY).toISOString() }]] as const) {
      const res = await md.post(`/api/admin/onsite/${remote.id}/${path}`).set("Origin", ORIGIN).send(body);
      assert.deepEqual([res.status, res.body.message], [404, "REQUEST_NOT_FOUND"], path);
    }
  });

  it("a city lead who is also a dispatcher still gets 404 for remote ids, and keeps the dispatcher pages", async () => {
    const id = (await prisma.user.findUniqueOrThrow({ where: { email: "on-lead@example.test" } })).id;
    await prisma.staffRoleGrant.create({ data: { userId: id, role: "dispatcher", grantedBy: "test", reason: "test" } });
    try {
      const remote = await req({ type: "remote" });
      const res = await lead.post(`/api/admin/onsite/${remote.id}/assign`).set("Origin", ORIGIN).send({ technicianId: tech });
      assert.deepEqual([res.status, res.body.message], [404, "REQUEST_NOT_FOUND"]);
      assert.equal((await lead.get("/api/admin/requests")).status, 200);
    } finally {
      await prisma.staffRoleGrant.deleteMany({ where: { userId: id, role: "dispatcher" } });
    }
  });

  it("technicians list counts each one's upcoming scheduled visits", async () => {
    await resetRequests();
    await req({ status: "appointment_scheduled", assigneeId: tech, appointmentKind: "onsite", appointmentAt: new Date(Date.now() + DAY) });
    await req({ status: "appointment_scheduled", assigneeId: tech, appointmentKind: "onsite", appointmentAt: new Date(Date.now() + 2 * DAY) });
    const t = (await lead.get("/api/admin/onsite/technicians")).body.find((x: { id: string }) => x.id === tech);
    assert.equal(t.scheduled, 2);
  });

  it("dispatcher is refused", async () => {
    const res = await dispatcher.get("/api/admin/onsite");
    assert.equal(res.status, 403);
    assert.match(res.body.message, /^POLICY_DENIED/);
  });
});
