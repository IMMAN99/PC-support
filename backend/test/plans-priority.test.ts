import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { createRequest, customerAgent, makeApp, ORIGIN, prisma } from "./helpers.js";
import { startPlanMonth } from "../src/plans/plans.js";
import { lockUser } from "../src/credits/ledger.js";
import { jobCast, type Customer } from "./job-helpers.js";

const subscribe = (userId: string) => prisma.$transaction((tx) => startPlanMonth(tx, { userId, plan: "home", paymentId: randomUUID(), amountToman: 1_995_000 }));
const cancel = (c: Customer, code: string) => c.agent.post(`/api/customer/requests/${code}/cancel`).set("Origin", ORIGIN);

describe("priority requests", () => {
  let app: INestApplication;
  let cast: Awaited<ReturnType<typeof jobCast>>;
  before(async () => { app = await makeApp(); cast = await jobCast(app, `plp${Date.now()}`); });
  after(async () => { await app.close(); });

  it("a subscriber's first 4 requests get priority, the 5th does not; cancelling gives nothing back", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    const flags: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await createRequest(app, {}, c);
      flags.push(r.priority);
      assert.equal((await cancel(c, r.code)).status, 200);
    }
    assert.deepEqual(flags, [true, true, true, true, false]);
    assert.equal((await prisma.subscription.findUniqueOrThrow({ where: { id: m.id } })).priorityUsed, 4);
  });
  it("two requests at once with one left: exactly one gets priority", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    await prisma.subscription.update({ where: { id: m.id }, data: { priorityUsed: 3 } });
    const rs = await Promise.all([createRequest(app, { clientKey: randomUUID() }, c), createRequest(app, { clientKey: randomUUID() }, c)]);
    assert.equal(rs.filter((r) => r.priority).length, 1);
  });
  it("a visit booking while an upgrade is settling does not deadlock", async () => {
    const c = await customerAgent(app);
    const m = await subscribe(c.userId);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // settle side: takes the customer lock first, then touches the Home row (as an upgrade does)
    const settle = prisma.$transaction(async (tx) => { await lockUser(tx, c.userId); await sleep(600); await tx.subscription.update({ where: { id: m.id }, data: { reminderSentAt: new Date() } }); }, { timeout: 15_000 });
    await sleep(150);
    const visit = createRequest(app, { type: "onsite", name: "مشتری حضوری", category: "نصب ویندوز", description: "نصب ویندوز", visitChoice: "visit", address: "تهران، خیابان آزمایشی ۱" }, c);
    const [a, b] = await Promise.allSettled([settle, visit]);
    assert.deepEqual([a.status, b.status], ["fulfilled", "fulfilled"], String((a as PromiseRejectedResult).reason ?? (b as PromiseRejectedResult).reason ?? ""));
  });
  it("a non-subscriber's request has priority false", async () => {
    const r = await createRequest(app);
    assert.equal(r.priority, false);
  });
  it("queue lists priority requests first, then oldest; the customer sees the flag", async () => {
    const plain = await createRequest(app);
    const c = await customerAgent(app);
    await subscribe(c.userId);
    const pri = await createRequest(app, {}, c);
    const q = (await cast.t1.agent.get("/api/queue")).body;
    const codes = q.waiting.map((r: { code: string }) => r.code);
    assert.ok(codes.indexOf(pri.code) < codes.indexOf(plain.code));
    assert.equal(q.waiting.find((r: { code: string }) => r.code === pri.code).priority, true);
    assert.equal((await c.agent.get(`/api/customer/requests/${pri.code}`)).body.priority, true);
  });
});
