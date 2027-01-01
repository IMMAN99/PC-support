import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { adminWithTotp, type Agent, approvedTechnician, createRequest, customerAgent, makeApp, ORIGIN, prisma, resetAll, resetRequests } from "./helpers.js";
import { eraseInactiveCustomers, eraseOldRequests } from "../src/retention/retention.js";

type C = Awaited<ReturnType<typeof customerAgent>>;
const DAY = 86_400_000;

describe("customer panel API", () => {
  let app: INestApplication;
  let admin: Agent;
  let tech: Agent;
  let techId: string;
  const post = (c: { agent: Agent }, url: string, body: object = {}) => c.agent.post(url).set("Origin", ORIGIN).send(body);
  const patch = (c: { agent: Agent }, url: string, body: object) => c.agent.patch(url).set("Origin", ORIGIN).send(body);
  const del = (c: { agent: Agent }, url: string) => c.agent.delete(url).set("Origin", ORIGIN);
  // One active request per technician (DB constraint): park earlier ones before assigning another.
  const assign = async (id: string) => {
    await prisma.serviceRequest.updateMany({ where: { assigneeId: techId, status: "assigned" }, data: { status: "escalated", assigneeId: null } });
    await prisma.serviceRequest.update({ where: { id }, data: { status: "assigned", assigneeId: techId } });
  };
  const device = { label: "لپ‌تاپ اتاق", os: "ویندوز ۱۱", tool: "anydesk", remoteId: "۱۲۳ ۴۵۶ ۷۸۹" };

  before(async () => {
    app = await makeApp();
    await resetRequests(); await resetAll();
    admin = (await adminWithTotp(app)).agent;
    const t = await approvedTechnician(app, admin, "cp-tech@example.test"); tech = t.agent; techId = t.userId;
  });
  after(async () => { await app.close(); });

  it("only signed-in people get in; a worker sees only their own requests", async () => {
    assert.equal((await tech.get("/api/customer/me")).status, 200);
    assert.deepEqual((await admin.get("/api/customer/requests")).body, []);
    const anon = await (await import("./helpers.js")).request(app.getHttpServer()).get("/api/customer/me");
    assert.equal(anon.status, 401);
  });

  it("profile: read, update, validation, audit", async () => {
    const c = await customerAgent(app);
    const me = await c.agent.get("/api/customer/me");
    assert.equal(me.status, 200);
    assert.deepEqual(me.body, { name: c.phone, phone: c.phone, contactMethod: null, address: null, devices: [] });

    const up = await patch(c, "/api/customer/me", { name: "سارا احمدی", contactMethod: "telegram", address: "تهران، خیابان آزمایشی ۲" });
    assert.equal(up.status, 200);
    const after1 = await c.agent.get("/api/customer/me");
    assert.equal(after1.body.name, "سارا احمدی");
    assert.equal(after1.body.contactMethod, "telegram");
    assert.equal(after1.body.address, "تهران، خیابان آزمایشی ۲");
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "customer.profile_updated", actorId: c.userId } }));

    assert.equal((await patch(c, "/api/customer/me", { name: "ا" })).status, 400);
    assert.equal((await patch(c, "/api/customer/me", { name: "ا".repeat(101) })).status, 400);
    assert.equal((await patch(c, "/api/customer/me", { contactMethod: "fax" })).status, 400);
    assert.equal((await patch(c, "/api/customer/me", { address: "x".repeat(301) })).status, 400);
    // an empty address clears it
    assert.equal((await patch(c, "/api/customer/me", { address: "" })).status, 200);
    assert.equal((await c.agent.get("/api/customer/me")).body.address, null);
  });

  it("a later request does not overwrite what the customer saved (R-2)", async () => {
    const c = await customerAgent(app);
    assert.equal((await patch(c, "/api/customer/me", { contactMethod: "telegram" })).status, 200);
    const r = await createRequest(app, { contactMethod: "phone" }, c);
    assert.equal((await prisma.customerProfile.findUniqueOrThrow({ where: { userId: c.userId } })).contactMethod, "telegram");
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "request.created", target: r.id, actorId: c.userId } }));
  });

  it("devices: add, edit, remove, limit, other customer's id", async () => {
    const c = await customerAgent(app);
    const other = await customerAgent(app);
    const add = await post(c, "/api/customer/devices", device);
    assert.equal(add.status, 201, JSON.stringify(add.body));
    assert.equal(add.body.remoteId, "123 456 789", "digits are stored as Latin");
    const id = add.body.id as string;
    assert.equal((await c.agent.get("/api/customer/me")).body.devices.length, 1);

    assert.equal((await post(c, "/api/customer/devices", { ...device, label: "" })).status, 400);
    assert.equal((await post(c, "/api/customer/devices", { ...device, tool: "teamviewer" })).status, 400);
    assert.equal((await post(c, "/api/customer/devices", { ...device, remoteId: "12;DROP" })).status, 400);
    assert.equal((await post(c, "/api/customer/devices", { ...device, os: "x".repeat(61) })).status, 400);

    const ed = await patch(c, `/api/customer/devices/${id}`, { ...device, label: "لپ‌تاپ دفتر", remoteId: "" });
    assert.equal(ed.status, 200);
    assert.equal(ed.body.label, "لپ‌تاپ دفتر");
    assert.equal(ed.body.remoteId, null);

    assert.equal((await patch(other, `/api/customer/devices/${id}`, device)).status, 404);
    assert.equal((await del(other, `/api/customer/devices/${id}`)).status, 404);
    assert.equal((await patch(c, "/api/customer/devices/not-a-uuid", device)).status, 404);
    assert.equal(await prisma.customerDevice.count({ where: { userId: c.userId } }), 1);

    assert.equal((await del(c, `/api/customer/devices/${id}`)).status, 204);
    assert.equal(await prisma.customerDevice.count({ where: { userId: c.userId } }), 0);

    for (let i = 0; i < 20; i++) assert.equal((await post(c, "/api/customer/devices", { ...device, label: `d${i}` })).status, 201);
    const over = await post(c, "/api/customer/devices", device);
    assert.equal(over.status, 409);
    assert.equal(over.body.message, "TOO_MANY_DEVICES");

    for (const a of ["added", "updated", "removed"]) {
      assert.ok(await prisma.auditLog.findFirst({ where: { action: `customer.device_${a}`, actorId: c.userId } }), a);
    }
  });

  it("requests: own list and detail only; staff notes hidden", async () => {
    const c = await customerAgent(app);
    const other = await customerAgent(app);
    const r1 = await createRequest(app, {}, c);
    const r2 = await createRequest(app, { type: "onsite", category: "ارتقای SSD", description: "", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" }, c);
    const theirs = await createRequest(app, {}, other);
    await prisma.requestEvent.create({ data: { requestId: r1.id, fromStatus: "new", toStatus: "assigned", actorId: techId, note: "یادداشت داخلی کارشناس" } });
    await prisma.serviceRequest.update({ where: { id: r1.id }, data: { publicNote: "کارشناس در راه است" } });

    const list = await c.agent.get("/api/customer/requests");
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((x: { code: string }) => x.code), [r2.code, r1.code]);
    assert.deepEqual(Object.keys(list.body[0]).sort(), ["category", "code", "createdAt", "hasTime", "priceWaiting", "status", "type", "updatedAt"]);

    const d = await c.agent.get(`/api/customer/requests/${r1.code}`);
    assert.equal(d.status, 200);
    assert.equal(d.body.code, r1.code);
    assert.equal(d.body.publicNote, "کارشناس در راه است");
    assert.equal(d.body.tool, "anydesk");
    assert.ok(!JSON.stringify(d.body).includes("یادداشت داخلی"), "staff note hidden");
    assert.ok(d.body.events.every((e: { note: unknown; byCustomer: boolean }) => e.byCustomer || e.note === null));
    assert.equal(d.body.events.length, 2);
    for (const k of ["customerPhone", "customerName", "assigneeId", "closingNote", "escalationNote"]) assert.equal(d.body[k], undefined, k);

    assert.equal((await c.agent.get(`/api/customer/requests/${theirs.code}`)).status, 404);
    assert.equal((await post(c, `/api/customer/requests/${theirs.code}/notes`, { body: "x" })).status, 404);
    assert.equal((await post(c, `/api/customer/requests/${theirs.code}/cancel`)).status, 404);
    assert.equal((await c.agent.get("/api/customer/requests/PC-ZZZZZZ")).status, 404);
  });

  it("notes: allowed on open requests (technician sees them), refused on closed", async () => {
    const c = await customerAgent(app);
    const r = await createRequest(app, {}, c);
    await assign(r.id);
    assert.equal((await post(c, `/api/customer/requests/${r.code}/notes`, { body: "" })).status, 400);
    assert.equal((await post(c, `/api/customer/requests/${r.code}/notes`, { body: "x".repeat(1001) })).status, 400);
    const ok = await post(c, `/api/customer/requests/${r.code}/notes`, { body: "الان در دسترسم" });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    // At most 50 customer notes per request (audit C-02).
    await prisma.requestEvent.createMany({ data: Array.from({ length: 49 }, () => ({ requestId: r.id, fromStatus: "assigned" as const, toStatus: "assigned" as const, byCustomer: true, actorId: c.userId, note: "n" })) });
    const full = await post(c, `/api/customer/requests/${r.code}/notes`, { body: "یکی دیگر" });
    assert.equal(full.status, 409);
    assert.equal(full.body.message, "TOO_MANY_NOTES");
    await prisma.requestEvent.deleteMany({ where: { requestId: r.id, note: "n" } });

    const det = await tech.get(`/api/requests/${r.id}`);
    assert.equal(det.status, 200);
    const ev = det.body.events.find((e: { byCustomer: boolean }) => e.byCustomer);
    assert.equal(ev.note, "الان در دسترسم");
    assert.equal(ev.toStatus, "assigned");
    const mine = await c.agent.get(`/api/customer/requests/${r.code}`);
    assert.equal(mine.body.events.find((e: { byCustomer: boolean }) => e.byCustomer).note, "الان در دسترسم");
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "customer.note_added", actorId: c.userId, target: r.id } }));

    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "resolved", closedAt: new Date() } });
    const closed = await post(c, `/api/customer/requests/${r.code}/notes`, { body: "ممنون" });
    assert.equal(closed.status, 409);
    assert.equal(closed.body.message, "REQUEST_CLOSED");
  });

  it("cancel: only while new", async () => {
    const c = await customerAgent(app);
    const r = await createRequest(app, {}, c);
    const ok = await post(c, `/api/customer/requests/${r.code}/cancel`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const row = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id }, include: { events: true } });
    assert.equal(row.status, "cancelled");
    assert.ok(row.closedAt);
    assert.ok(row.events.some((e) => e.toStatus === "cancelled" && e.fromStatus === "new" && e.byCustomer && e.actorId === c.userId));
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "customer.request_cancelled", actorId: c.userId, target: r.id } }));
    assert.equal((await post(c, `/api/customer/requests/${r.code}/cancel`)).status, 409);

    const r2 = await createRequest(app, {}, c);
    await assign(r2.id);
    const no = await post(c, `/api/customer/requests/${r2.code}/cancel`);
    assert.equal(no.status, 409);
    assert.equal(no.body.message, "NOT_CANCELLABLE");
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r2.id } })).status, "assigned");
  });

  it("detail says when the request's personal data was erased (A-46), without the timestamp", async () => {
    const c = await customerAgent(app);
    const r = await createRequest(app, { type: "onsite", category: "ارتقای SSD", description: "لپ‌تاپ کند است", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۲" }, c);
    await assign(r.id);
    assert.equal((await post(c, `/api/customer/requests/${r.code}/notes`, { body: "عصر خانه‌ام" })).status, 201);
    const before = await c.agent.get(`/api/customer/requests/${r.code}`);
    assert.equal(before.body.erased, false);
    await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "resolved", closedAt: new Date(), publicNote: "انجام شد" } });

    assert.ok(await eraseOldRequests(new Date(Date.now() + 400 * DAY)) >= 1);
    const d = await c.agent.get(`/api/customer/requests/${r.code}`);
    assert.equal(d.status, 200);
    assert.equal(d.body.erased, true);
    assert.equal(d.body.personalDataErasedAt, undefined);
    assert.equal(d.body.description, "");
    assert.equal(d.body.address, null);
    assert.equal(d.body.publicNote, null);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).customerSeenAt, null); // when they last looked goes too
    assert.ok(d.body.events.every((e: { note: unknown }) => e.note === null));
  });

  it("technician detail lists the customer's saved devices", async () => {
    const c = await customerAgent(app);
    await post(c, "/api/customer/devices", device);
    const r = await createRequest(app, {}, c);
    await assign(r.id);
    const det = await tech.get(`/api/requests/${r.id}`);
    assert.equal(det.status, 200);
    assert.equal(det.body.customerDevices.length, 1);
    assert.equal(det.body.customerDevices[0].label, device.label);
    assert.equal(det.body.customerDevices[0].remoteId, "123 456 789");
  });

  it("admin detail shows the customer's username; the technician's does not", async () => {
    const c = await customerAgent(app);
    assert.equal((await post(c, "/api/auth/update-user", { username: "Cust_Name" })).status, 200);
    const r = await createRequest(app, {}, c);
    assert.equal((await admin.get(`/api/requests/${r.id}`)).body.customerUsername, "Cust_Name");
    await assign(r.id);
    assert.equal((await tech.get(`/api/requests/${r.id}`)).body.customerUsername, undefined);
  });

  it("delete account: sessions, profile and devices go; requests stay unlinked", async () => {
    const c = await customerAgent(app);
    await post(c, "/api/customer/devices", device);
    const r = await createRequest(app, {}, c);
    assert.equal((await c.agent.get("/api/me")).status, 200);
    const res = await del(c, "/api/customer/me");
    assert.equal(res.status, 204);
    assert.equal((await c.agent.get("/api/me")).status, 401);
    assert.equal(await prisma.user.count({ where: { id: c.userId } }), 0);
    assert.equal(await prisma.customerProfile.count({ where: { userId: c.userId } }), 0);
    assert.equal(await prisma.customerDevice.count({ where: { userId: c.userId } }), 0);
    const kept = await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } });
    assert.equal(kept.customerId, null);
    assert.equal(kept.customerPhone, null); // erased at deletion (audit F-13)
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "customer.deleted", target: c.userId } }));
  });

  it("inactive customers are erased after 12 months; staff untouched", async () => {
    const old = await customerAgent(app);
    const recent = await customerAgent(app);
    const r = await createRequest(app, {}, old);
    const now = new Date();
    await prisma.customerProfile.update({ where: { userId: old.userId }, data: { lastActiveAt: new Date(now.getTime() - 366 * DAY) } });
    await prisma.customerProfile.update({ where: { userId: recent.userId }, data: { lastActiveAt: new Date(now.getTime() - 364 * DAY) } });
    // a staff user with an old profile row is not a customer
    await prisma.customerProfile.upsert({ where: { userId: techId }, create: { userId: techId, lastActiveAt: new Date(now.getTime() - 400 * DAY) }, update: { lastActiveAt: new Date(now.getTime() - 400 * DAY) } });

    const n = await eraseInactiveCustomers(now);
    assert.ok(n >= 1);
    assert.equal(await prisma.user.count({ where: { id: old.userId } }), 0);
    assert.equal(await prisma.user.count({ where: { id: recent.userId } }), 1);
    assert.equal(await prisma.user.count({ where: { id: techId } }), 1);
    assert.equal((await prisma.serviceRequest.findUniqueOrThrow({ where: { id: r.id } })).customerId, null);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "customer.deleted", target: old.userId } }));
  });

  it("using the panel keeps the account alive (lastActiveAt refreshed)", async () => {
    const c = await customerAgent(app);
    await prisma.customerProfile.update({ where: { userId: c.userId }, data: { lastActiveAt: new Date(Date.now() - 366 * DAY) } });
    assert.equal((await c.agent.get("/api/customer/me")).status, 200);
    await eraseInactiveCustomers();
    assert.equal(await prisma.user.count({ where: { id: c.userId } }), 1);
  });
});
