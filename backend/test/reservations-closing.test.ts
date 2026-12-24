import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { type Agent, makeApp, ORIGIN, prisma, resetAll, resetRequests } from "./helpers.js";
import { staff } from "./money-helpers.js";
import { fresh, NOW, reservation, SAT, SAT_KEY, SUN, SUN_KEY } from "./reservation-helpers.js";
import { bookedIn, setClosedDays } from "../src/reservations/closing.js";
import { tehranIso, persianKey, addDays, tehranAt } from "../src/reservations/office-days.js";

describe("closing the office marks the reservations of that time", () => {
  let app: INestApplication, md: { agent: Agent; id: string }, support: { agent: Agent; id: string };
  const close = (value: unknown, now = NOW) => setClosedDays(value, md.id, now);
  const marked = async (...ids: string[]) => Promise.all(ids.map(async (id) => (await fresh(id)).closureAt !== null));
  before(async () => {
    app = await makeApp();
    await resetAll();
    md = await staff(app, "rc-md@example.test", ["md"]);
    support = await staff(app, "rc-support@example.test", ["support"]);
  });
  beforeEach(async () => { await resetRequests(); await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); await prisma.devOutbox.deleteMany(); await prisma.staffMessage.deleteMany(); });
  after(async () => { await prisma.setting.deleteMany({ where: { key: "office.closed_days" } }); await app.close(); });

  it("a whole day: every office reservation of that day, also one of a remote job; nothing else", async () => {
    const [a, b, other, home, done, sample] = [await reservation(SAT, 10), await reservation(SAT, 16, { type: "remote", visitChoice: null }), await reservation(SUN, 10),
      await reservation(SAT, 11, { visitChoice: "visit", appointmentKind: "onsite" }), await reservation(SAT, 12, { status: "resolved" }), await reservation(SAT, 13, { isSample: true })];
    assert.equal(await bookedIn(SAT_KEY, NOW), 2);
    await close([SAT_KEY]);
    assert.deepEqual(await marked(a.id, b.id, other.id, home.id, done.id, sample.id), [true, true, false, false, false, false]);
    assert.equal((await fresh(a.id)).closureAt!.getTime(), NOW.getTime());
  });
  it("from a time on: only reservations at or after it; a later closing time lets the others go", async () => {
    const [am, noon, pm] = [await reservation(SAT, 10), await reservation(SAT, 14), await reservation(SAT, 16)];
    assert.deepEqual([await bookedIn(`${SAT_KEY}T14:00`, NOW), await bookedIn(`${SAT_KEY}T14:30`, NOW)], [2, 1]);
    await close([`${SAT_KEY}T14:00`]);
    assert.deepEqual(await marked(am.id, noon.id, pm.id), [false, true, true]);
    await close([`${SAT_KEY}T15:00`]);
    assert.deepEqual(await marked(am.id, noon.id, pm.id), [false, false, true]);
  });
  it("opening the day again gives the time back; closing it again marks it again, but not a time that was already cancelled", async () => {
    const [a, lost] = [await reservation(SAT, 10), await reservation(SAT, 12)];
    await close([SAT_KEY]);
    await prisma.serviceRequest.update({ where: { id: lost.id }, data: { appointmentAt: null, closureAt: null, lostDay: new Date(SAT) } });
    await close([]);
    assert.deepEqual(await marked(a.id, lost.id), [false, false]);
    await close([SAT_KEY]);
    assert.deepEqual(await marked(a.id, lost.id), [true, false]);
  });
  it("a second change keeps the first mark's time; a reservation already past is left alone", async () => {
    const a = await reservation(SAT, 10), past = await reservation("2026-12-22", 10);
    await close([SAT_KEY]);
    await close(["1405-10-01", SAT_KEY, SUN_KEY], new Date(NOW.getTime() + 3_600_000));
    assert.equal((await fresh(a.id)).closureAt!.getTime(), NOW.getTime());
    assert.deepEqual(await marked(past.id), [false]);
  });
  it("customer service gets one message for each day with reservations, with the count; nobody else, and none for an empty day", async () => {
    // the panel message replaced the SMS of its own (owner, 2026-12-23); the SMS rules are tested in staff-sms.test.ts
    const told = async () => (await prisma.staffMessage.findMany({ where: { kind: "office_closed" }, orderBy: { target: "asc" } })).map((m) => [m.userId, m.target, m.count]);
    await reservation(SAT, 10); await reservation(SAT, 12);
    await close([SAT_KEY, SUN_KEY]);
    assert.deepEqual(await told(), [[support.id, SAT, 2]]);
    await prisma.staffMessage.updateMany({ data: { readAt: NOW } });
    await close([SAT_KEY, SUN_KEY]);
    assert.equal(await prisma.staffMessage.count({ where: { readAt: null } }), 0);
    assert.equal(await prisma.devOutbox.count(), 0);
    await close([`${SUN_KEY}T14:00`]);
    await reservation(SUN, 11); await reservation(SUN, 15);
    await close([`${SUN_KEY}T14:30`]);
    assert.deepEqual((await told()).at(-1), [support.id, SUN, 1]);
    await close([SUN_KEY]);
    assert.deepEqual((await told()).at(-1), [support.id, SUN, 2], "closing more of a day tells the day's whole count");
  });
  it("over the API: a wrong value is refused and marks nothing; only the managing director sees the count", async () => {
    const iso = addDays(tehranIso(new Date()), 3), key = persianKey(iso), r = await reservation(iso, 11);
    const put = (value: unknown) => md.agent.put("/api/admin/settings/office.closed_days").set("Origin", ORIGIN).send({ value });
    assert.equal((await put([`${key}T09:00`])).status, 400);
    assert.deepEqual(await marked(r.id), [false]);
    const count = (a: Agent, closing: string) => a.get("/api/admin/office-days/booked").query({ closing });
    assert.deepEqual((await count(md.agent, `${key}T11:00`)).body, { count: 1 });
    assert.deepEqual([(await count(md.agent, "nonsense")).status, (await count(support.agent, key)).status], [400, 403]);
    assert.equal((await put([`${key}T11:00`])).status, 204);
    assert.deepEqual(await marked(r.id), [true]);
    const p = (await md.agent.get("/api/presence")).body;
    assert.deepEqual([p.officeClosedDays, p.officeClosesEarly], [[], { [key]: "11:00" }]);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "setting.changed", target: "office.closed_days", actorId: md.id } }));
    assert.ok(tehranAt(iso, 11) > new Date());
  });
});
