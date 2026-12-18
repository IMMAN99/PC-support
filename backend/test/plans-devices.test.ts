import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { customerAgent, makeApp, ORIGIN, prisma } from "./helpers.js";
import { startPlanMonth } from "../src/plans/plans.js";
import { claimedRequest, jobCast, post, type Customer } from "./job-helpers.js";

const DAY = 86_400_000;
const subscribe = (userId: string, plan: "home" | "office" = "home") =>
  prisma.$transaction((tx) => startPlanMonth(tx, { userId, plan, paymentId: randomUUID(), amountToman: plan === "home" ? 1_995_000 : 5_670_000 }));
const addDevice = (c: Customer, remoteId: string) => c.agent.post("/api/customer/devices").set("Origin", ORIGIN).send({ label: "PC", tool: "anydesk", remoteId });
/** Closes the customer's earlier requests so the open-request limit doesn't stop the next one. */
const closeAll = (c: Customer) => prisma.serviceRequest.updateMany({ where: { customerId: c.userId }, data: { status: "resolved" } });
const setDevices = (c: Customer, devices: string[]) => c.agent.put("/api/customer/plan/devices").set("Origin", ORIGIN).send({ devices });

describe("registered computers and plan free diagnosis", () => {
  let app: INestApplication;
  let cast: Awaited<ReturnType<typeof jobCast>>;
  before(async () => { app = await makeApp(); cast = await jobCast(app, `pld${Date.now()}`); });
  after(async () => { await app.close(); });

  const uid = () => `${Math.floor(100_000_000 + Math.random() * 899_999_999)}`;

  it("customer sets two computers on Home; a third is too many; unknown IDs are refused", async () => {
    const c = await customerAgent(app);
    await subscribe(c.userId);
    const [a, b, d] = [uid(), uid(), uid()];
    for (const id of [a, b, d]) assert.equal((await addDevice(c, id.replace(/(\d{3})(?=\d)/g, "$1 "))).status, 201);
    const ok = await setDevices(c, [a, b]);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.devices, [a, b]);
    assert.deepEqual((await setDevices(c, [a, b, d])).body.message, "TOO_MANY_PLAN_DEVICES");
    assert.deepEqual((await setDevices(c, ["999999999"])).body.message, "UNKNOWN_DEVICE");
  });
  it("second change within 30 days → DEVICE_CHANGE_LIMIT", async () => {
    const c = await customerAgent(app);
    await subscribe(c.userId);
    const [a, b, d] = [uid(), uid(), uid()];
    for (const id of [a, b, d]) await addDevice(c, id);
    assert.equal((await setDevices(c, [a])).status, 200);       // first set: free
    assert.equal((await setDevices(c, [b])).status, 200);       // the month's one change
    const r = await setDevices(c, [d]);
    assert.deepEqual([r.status, r.body.message], [409, "DEVICE_CHANGE_LIMIT"]);
  });
  it("after an Office → Home downgrade cuts the list, the customer picks which computers to keep, free", async () => {
    const c = await customerAgent(app);
    const office = await subscribe(c.userId, "office");
    const ids = [uid(), uid(), uid()];
    for (const id of ids) await addDevice(c, id);
    assert.equal((await setDevices(c, ids)).status, 200);
    await prisma.subscription.update({ where: { id: office.id }, data: { devicesChangedAt: new Date() } }); // a change was just used
    const home = await subscribe(c.userId, "home"); // queued after Office
    await prisma.subscription.update({ where: { id: office.id }, data: { startsAt: new Date(Date.now() - 31 * DAY), endsAt: new Date(Date.now() - DAY) } });
    await prisma.subscription.update({ where: { id: home.id }, data: { startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + 29 * DAY) } });
    assert.equal((await c.agent.get("/api/customer/plan")).body.active.devicesChangeLeft, 1);
    const r = await setDevices(c, [ids[1], ids[2]]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.devices, [ids[1], ids[2]]);
  });
  it("no plan → NO_PLAN", async () => {
    const c = await customerAgent(app);
    const a = uid(); await addDevice(c, a);
    assert.deepEqual((await setDevices(c, [a])).body.message, "NO_PLAN");
  });
  it("free check twice on a covered computer passes; an uncovered one keeps the once rule", async () => {
    const c = await customerAgent(app);
    await subscribe(c.userId);
    const a = uid(), other = uid(); await addDevice(c, a); await setDevices(c, [a]);
    for (let i = 0; i < 2; i++) {
      const { request } = await claimedRequest(app, cast.t1, { customer: c });
      const r = await post(cast.t1.agent, `/api/requests/${request.id}/free-check`, { deviceId: a });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.byPlan, true);
      await closeAll(c);
    }
    const { request } = await claimedRequest(app, cast.t1, { customer: c });
    assert.equal((await post(cast.t1.agent, `/api/requests/${request.id}/free-check`, { deviceId: other })).status, 201); // first normal one for this phone
    await closeAll(c);
    const { request: r2 } = await claimedRequest(app, cast.t1, { customer: c });
    assert.deepEqual((await post(cast.t1.agent, `/api/requests/${r2.id}/free-check`, { deviceId: uid() })).body.message, "FREE_CHECK_USED");
  });
  it("after the plan ends the covered computer keeps the once rule", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    const a = uid(); await addDevice(c, a); await setDevices(c, [a]);
    const first = await claimedRequest(app, cast.t1, { customer: c });
    assert.equal((await post(cast.t1.agent, `/api/requests/${first.request.id}/free-check`, { deviceId: a })).body.byPlan, true);
    await prisma.subscription.update({ where: { id: m.id }, data: { startsAt: new Date(Date.now() - 40 * DAY), endsAt: new Date(Date.now() - 10 * DAY) } });
    const second = await claimedRequest(app, cast.t1, { customer: c });
    const r = await post(cast.t1.agent, `/api/requests/${second.request.id}/free-check`, { deviceId: a });
    assert.deepEqual([r.status, r.body.byPlan], [201, false]); // first normal one
    const third = await claimedRequest(app, cast.t1, { customer: c });
    assert.deepEqual((await post(cast.t1.agent, `/api/requests/${third.request.id}/free-check`, { deviceId: a })).body.message, "FREE_CHECK_USED");
  });
  it("another customer's covered ID gives no plan free check", async () => {
    const sub = await customerAgent(app);
    await subscribe(sub.userId);
    const a = uid(); await addDevice(sub, a); await setDevices(sub, [a]);
    const stranger = await customerAgent(app);
    const { request } = await claimedRequest(app, cast.t1, { customer: stranger });
    const r = await post(cast.t1.agent, `/api/requests/${request.id}/free-check`, { deviceId: a });
    assert.equal(r.body.byPlan, false);
  });
});
