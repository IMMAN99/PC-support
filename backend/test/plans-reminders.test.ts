import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { approvedTechnician, customerAgent, makeApp, nextMobile, ORIGIN, prisma } from "./helpers.js";
import { startPlanMonth } from "../src/plans/plans.js";
import { sendPlanReminders } from "../src/plans/reminders.js";
import { config } from "../src/config.js";
import { staff } from "./money-helpers.js";

const DAY = 86_400_000;
const subscribe = (userId: string) => prisma.$transaction((tx) => startPlanMonth(tx, { userId, plan: "home", paymentId: randomUUID(), amountToman: 1_995_000 }));
/** Makes the month end in `days` days. */
const endsIn = (id: string, days: number) => prisma.subscription.update({ where: { id }, data: { startsAt: new Date(Date.now() + days * DAY - 30 * DAY), endsAt: new Date(Date.now() + days * DAY) } });
const outbox = (phone: string) => prisma.devOutbox.count({ where: { recipient: phone, subject: "Plan renewal reminder" } });

describe("plan reminders, retention and the subscriptions list", () => {
  let app: INestApplication;
  before(async () => { app = await makeApp(); });
  after(async () => { await app.close(); });

  it("reminder sent once, 3 days before the end", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    await endsIn(m.id, 10);
    await sendPlanReminders(new Date());
    assert.equal(await outbox(c.phone), 0);
    await endsIn(m.id, 2);
    await sendPlanReminders(new Date());
    await sendPlanReminders(new Date());
    assert.equal(await outbox(c.phone), 1);
  });
  it("the reminder date is the Jalali day in Tehran", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    const endsAt = new Date("2026-12-21T21:00:00Z"); // 00:30 on 22 Dec in Tehran = 1 Dey 1405
    await prisma.subscription.update({ where: { id: m.id }, data: { startsAt: new Date(endsAt.getTime() - 30 * DAY), endsAt } });
    await sendPlanReminders(new Date(endsAt.getTime() - DAY));
    const msg = await prisma.devOutbox.findFirstOrThrow({ where: { recipient: c.phone, subject: "Plan renewal reminder" } });
    assert.equal(msg.body, "۱۴۰۵/۱۰/۰۱");
  });
  it("no reminder when the next month is paid", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    await endsIn(m.id, 2);
    await subscribe(c.userId); // renewal queued after it
    await sendPlanReminders(new Date());
    assert.equal(await outbox(c.phone), 0);
  });
  it("production without a template skips the SMS and still marks it sent", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    await endsIn(m.id, 1);
    const saved = { provider: config.sms.provider, tpl: config.smsPlanTemplate };
    Object.assign(config.sms, { provider: "smsir" }); Object.assign(config, { smsPlanTemplate: "" });
    try { await sendPlanReminders(new Date()); } finally { Object.assign(config.sms, { provider: saved.provider }); Object.assign(config, { smsPlanTemplate: saved.tpl }); }
    assert.equal(await outbox(c.phone), 0);
    assert.ok((await prisma.subscription.findUniqueOrThrow({ where: { id: m.id } })).reminderSentAt);
  });
  describe("with an SMS provider", () => {
    let server: Server, answer = 200, calls: string[] = [];
    const saved = { sms: { ...config.sms }, tpl: config.smsPlanTemplate };
    before(async () => {
      server = createServer((req, res) => {
        calls.push(new URL(req.url!, "http://x").searchParams.get("receptor")!);
        res.end(JSON.stringify({ return: { status: answer } }));
      });
      await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
      Object.assign(config.sms, { provider: "kavenegar", apiKey: "k", base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
      Object.assign(config, { smsPlanTemplate: "plan" });
    });
    after(async () => {
      Object.assign(config.sms, saved.sms); Object.assign(config, { smsPlanTemplate: saved.tpl });
      await new Promise((ok) => server.close(ok));
    });
    const due = async () => {
      const phone = nextMobile();
      const u = await prisma.user.create({ data: { id: randomUUID(), name: "م", email: `${phone}@example.test`, role: "customer", phoneNumber: phone } });
      const m = await subscribe(u.id);
      await endsIn(m.id, 2);
      return { phone, sentAt: async () => (await prisma.subscription.findUniqueOrThrow({ where: { id: m.id } })).reminderSentAt };
    };
    it("a failed reminder is tried again on the next run, a sent one is not", async () => {
      const m = await due();
      answer = 500; calls = [];
      await sendPlanReminders(new Date());
      assert.deepEqual([calls.filter((p) => p === m.phone).length, await m.sentAt()], [1, null]);
      answer = 200;
      await sendPlanReminders(new Date());
      await sendPlanReminders(new Date());
      assert.equal(calls.filter((p) => p === m.phone).length, 2);
      assert.ok(await m.sentAt());
    });
    it("two runs at once send one reminder", async () => {
      const m = await due();
      answer = 200; calls = [];
      await Promise.all([sendPlanReminders(new Date()), sendPlanReminders(new Date())]);
      assert.equal(calls.filter((p) => p === m.phone).length, 1);
    });
  });
  it("deleting the account keeps subscription rows without devices", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    await prisma.subscription.update({ where: { id: m.id }, data: { devices: ["123456789"] } });
    const del = await c.agent.delete("/api/customer/me").set("Origin", ORIGIN).send({ forfeit: true });
    assert.equal(del.status, 204, JSON.stringify(del.body));
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: m.id } });
    assert.deepEqual([row.userId, row.devices, row.plan], [null, [], "home"]);
  });
  it("finance lists active subscribers with masked phones and no remote IDs; support can list; a technician can't", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    await prisma.subscription.update({ where: { id: m.id }, data: { devices: ["987654321"] } });
    const fin = await staff(app, `plr-fin-${Date.now()}@example.test`, ["finance_manager"]);
    const res = await fin.agent.get("/api/admin/subscriptions?state=active");
    assert.equal(res.status, 200);
    const row = res.body.find((r: { userId: string }) => r.userId === c.userId);
    assert.deepEqual([row.plan, row.phone, row.priorityUsed, row.priorityLimit, row.deviceCount, row.paidAheadMonths], ["home", `${c.phone.slice(0, 4)}***${c.phone.slice(-4)}`, 0, 4, 1, 0]);
    assert.ok(!JSON.stringify(res.body).includes("987654321"));
    const sup = await staff(app, `plr-sup-${Date.now()}@example.test`, ["support"]);
    assert.equal((await sup.agent.get("/api/admin/subscriptions")).status, 200);
    const md = await staff(app, `plr-md-${Date.now()}@example.test`, ["md"]);
    const tech = await approvedTechnician(app, md.agent, `plr-t-${Date.now()}@example.test`);
    assert.equal((await tech.agent.get("/api/admin/subscriptions")).status, 403);
    assert.equal((await fin.agent.get("/api/admin/subscriptions?state=bogus")).status, 400);
  });
});
