import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { nextMobile, prisma, resetAll, resetRequests } from "./helpers.js";
import { SmsError } from "../src/messaging/messaging.js";
import { tehranAt } from "../src/reservations/office-days.js";
import { sweepStaffSms } from "../src/staff-messages/sms.js";

const DAY = "2026-12-23", NOON = tehranAt(DAY, 12), MIN = 60_000;
const at = (min: number, from = NOON) => new Date(from.getTime() + min * MIN);

describe("an SMS to a worker who isn't in the panel", () => {
  let tech: string, support: string, n = 0;
  const phone = { tech: nextMobile(), support: nextMobile() };
  /** Straight into the database, so the clock is ours. */
  const message = (createdAt: Date, o: Record<string, unknown> = {}) => prisma.staffMessage.create({ data: { userId: tech, kind: "taken_away", target: `t${++n}`, createdAt, ...o } });
  const sent = async (to = phone.tech) => (await prisma.devOutbox.findMany({ where: { recipient: to }, orderBy: { createdAt: "asc" } })).map((m) => m.body);
  const seen = (lastSeenAt: Date) => prisma.staffPanel.upsert({ where: { userId: tech }, create: { userId: tech, lastSeenAt }, update: { lastSeenAt } });
  before(async () => {
    await resetAll();
    const user = (id: string, role: string, phoneNumber: string) => prisma.user.create({ data: { id, name: id, email: `${id}@example.test`, role, phoneNumber, phoneNumberVerified: true, twoFactorEnabled: role === "admin" } });
    tech = (await user("ss-tech", "technician", phone.tech)).id;
    support = (await user("ss-support", "admin", phone.support)).id;
    await prisma.technicianApplication.create({ data: { userId: tech, status: "approved" } });
    await prisma.staffRoleGrant.create({ data: { userId: support, role: "support", grantedBy: "test", reason: "test" } });
  });
  beforeEach(async () => { await resetRequests(); for (const t of [prisma.staffMessage, prisma.staffPanel, prisma.devOutbox, prisma.leaveRequest]) await (t as typeof prisma.devOutbox).deleteMany(); });
  after(async () => { await resetAll(); await prisma.$disconnect(); });

  it("panel closed: one SMS at once with the number of messages, then no more", async () => {
    await message(NOON); await message(NOON);
    assert.equal(await sweepStaffSms(at(1)), 1);
    assert.deepEqual(await sent(), ["۲"]);
    assert.equal(await sweepStaffSms(at(2)), 0);
    assert.equal(await sweepStaffSms(at(600)), 0);
    assert.equal((await sent()).length, 1);
  });
  it("panel open: only after five minutes unread", async () => {
    await message(NOON); await message(NOON, { readAt: at(3) });
    for (const [min, want] of [[1, 0], [4, 0], [5, 1]]) { await seen(at(min)); assert.equal(await sweepStaffSms(at(min)), want, `minute ${min}`); }
    assert.deepEqual(await sent(), ["۱"]);
  });
  it("panel closed again two minutes after its last question", async () => {
    await message(NOON); await seen(NOON);
    assert.equal(await sweepStaffSms(at(1.9)), 0);
    assert.equal(await sweepStaffSms(at(2.1)), 1);
  });
  it("0 messages, no SMS: read, or the work is done, also when it is done in the last moment", async () => {
    const r = await prisma.serviceRequest.create({ data: { code: `SS-${Date.now()}`, type: "remote", category: "x", description: "x", status: "new" } });
    await message(NOON, { readAt: NOON });
    await message(NOON, { kind: "request_new", target: r.id });
    assert.equal(await sweepStaffSms(at(1), { before: async () => { await prisma.serviceRequest.update({ where: { id: r.id }, data: { status: "assigned", assigneeId: support } }); } }), 0);
    assert.equal(await sweepStaffSms(at(2)), 0);
    assert.deepEqual(await sent(), []);
  });
  it("nothing from 21:00 to 8:00, except the office and urgent requests", async () => {
    const night = tehranAt(DAY, 21), two = tehranAt("2026-12-24", 2), eight = tehranAt("2026-12-24", 8);
    await message(night);
    assert.equal(await sweepStaffSms(night), 0);
    assert.equal(await sweepStaffSms(new Date(eight.getTime() - 1000)), 0);
    await message(two, { rush: "urgent" });
    await message(two, { userId: support, kind: "office_opened", target: "2026-12-26", rush: "office" });
    assert.equal(await sweepStaffSms(two), 2);
    assert.deepEqual([await sent(), await sent(phone.support)], [["۲"], ["۱"]]); // the number is what waits in the panel, so the quiet one counts too
    assert.equal(await sweepStaffSms(eight), 0); // it was covered at night
    await message(new Date(night.getTime() + 1));
    assert.equal(await sweepStaffSms(new Date(eight.getTime() - 1000)), 0);
    assert.equal(await sweepStaffSms(eight), 1);
  });
  it("at most one in 15 minutes; urgent and office may break that once each", async () => {
    await message(NOON); assert.equal(await sweepStaffSms(NOON), 1);
    await message(at(5)); assert.equal(await sweepStaffSms(at(10)), 0);
    await message(at(10), { rush: "urgent" }); assert.equal(await sweepStaffSms(at(10)), 1);
    await message(at(12), { rush: "urgent" }); assert.equal(await sweepStaffSms(at(12)), 0);
    await message(at(12), { rush: "office" }); assert.equal(await sweepStaffSms(at(12)), 1);
    await message(at(13)); assert.equal(await sweepStaffSms(at(26)), 0);
    assert.equal(await sweepStaffSms(at(27)), 1);
  });
  it("on leave: none, not even afterwards", async () => {
    await prisma.leaveRequest.create({ data: { technicianId: tech, startsAt: at(-60), hours: 2, status: "approved" } });
    await message(NOON);
    assert.equal(await sweepStaffSms(at(1)), 0);
    assert.equal(await sweepStaffSms(at(120)), 0);
    await message(at(121));
    assert.equal(await sweepStaffSms(at(121)), 1);
  });
  it("refused: once more after five minutes, then not again; doubtful: not again", async () => {
    let calls = 0;
    const no = (doubtful: boolean) => async () => { calls++; throw new SmsError(doubtful); };
    await message(NOON);
    await sweepStaffSms(NOON, { send: no(false) });
    await sweepStaffSms(at(4), { send: no(false) }); assert.equal(calls, 1);
    await sweepStaffSms(at(5), { send: no(false) }); assert.equal(calls, 2);
    await sweepStaffSms(at(60), { send: no(false) }); assert.equal(calls, 2);
    await message(at(61));
    await sweepStaffSms(at(61), { send: no(true) }); assert.equal(calls, 3);
    await sweepStaffSms(at(120), { send: no(false) }); assert.equal(calls, 3);
    assert.equal(await prisma.staffMessage.count({ where: { readAt: null } }), 2);
  });
  it("a refused one doesn't hold the next one back for 15 minutes", async () => {
    await message(NOON);
    await sweepStaffSms(NOON, { send: async () => { throw new SmsError(false); } });
    await message(at(1));
    assert.equal(await sweepStaffSms(at(1)), 1);
    assert.deepEqual(await sent(), ["۲"]);
    assert.equal(await sweepStaffSms(at(20)), 0, "the first one was covered by it");
  });
  it("nobody without a confirmed number, a stopped, removed or roleless worker", async () => {
    await message(NOON); await message(NOON, { userId: support, kind: "office_opened", target: "2026-12-26" });
    const none = async (off: () => Promise<unknown>, on: () => Promise<unknown>) => { await off(); assert.equal(await sweepStaffSms(NOON, { only: tech }), 0); await on(); };
    const user = (data: object) => () => prisma.user.update({ where: { id: tech }, data });
    const stage = (status: "approved" | "suspended") => () => prisma.technicianApplication.update({ where: { userId: tech }, data: { status } });
    await none(user({ phoneNumberVerified: false }), user({ phoneNumberVerified: true }));
    await none(user({ banned: true }), user({ banned: false }));
    await none(stage("suspended"), stage("approved"));
    await prisma.staffRoleGrant.updateMany({ where: { userId: support }, data: { role: "growth" } });
    assert.equal(await sweepStaffSms(NOON, { only: support }), 0);
    await prisma.staffRoleGrant.updateMany({ where: { userId: support }, data: { role: "support" } });
    assert.equal(await sweepStaffSms(NOON), 2);
  });
  it("a panel-only message causes none, but counts in one that goes for another reason", async () => {
    await message(NOON, { sms: false });
    assert.equal(await sweepStaffSms(NOON), 0);
    await message(at(1));
    assert.equal(await sweepStaffSms(at(1)), 1);
    assert.deepEqual(await sent(), ["۲"]);
  });
  it("a new request: not to a technician who took another job or switched to away meanwhile", async () => {
    const make = (data: object) => prisma.serviceRequest.create({ data: { code: `SS-${Date.now()}-${++n}`, type: "remote", category: "x", description: "x", status: "new", ...data } });
    const r = await make({}), present = (available: boolean) => prisma.technicianPresence.upsert({ where: { userId: tech }, create: { userId: tech, available }, update: { available } });
    await message(NOON, { kind: "request_new", target: r.id });
    await present(false); assert.equal(await sweepStaffSms(at(1)), 0);
    await present(true);
    const job = await make({ status: "in_progress", assigneeId: tech });
    assert.equal(await sweepStaffSms(at(2)), 0);
    await message(at(3)); assert.equal(await sweepStaffSms(at(3)), 1);
    assert.deepEqual(await sent(), ["۲"], "another message goes, and the number is what the panel shows");
    await prisma.staffMessage.updateMany({ where: { kind: "request_new" }, data: { smsAt: null } });
    await prisma.serviceRequest.delete({ where: { id: job.id } });
    assert.equal(await sweepStaffSms(at(20)), 1, "free again, and it still waits");
    await prisma.technicianPresence.deleteMany();
  });
  it("a round in which nobody could be handled counts as failed", async () => {
    await message(NOON);
    const log = console.error; console.error = () => {};
    try { await assert.rejects(sweepStaffSms(NOON, { send: async () => { throw new Error("x"); } })); } finally { console.error = log; }
  });
  it("two rounds at the same moment send one", async () => {
    await message(NOON);
    assert.deepEqual((await Promise.all([1, 2, 3].map(() => sweepStaffSms(NOON)))).sort(), [0, 0, 1]);
    assert.equal((await sent()).length, 1);
  });
});
