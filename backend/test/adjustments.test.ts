import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { customerAgent, type Agent, makeApp, ORIGIN, prisma, resetAll } from "./helpers.js";
import { giveLot, staff } from "./money-helpers.js";
import { balanceOf } from "../src/credits/ledger.js";

describe("credit adjustments", () => {
  let app: INestApplication;
  let billing: { agent: Agent; id: string }, finance: { agent: Agent; id: string }, md: { agent: Agent; id: string };
  let cust: string;
  const prepare = (body: Record<string, unknown>) => billing.agent.post("/api/admin/adjustments").set("Origin", ORIGIN).send({ userId: cust, reason: "خرابی کار", ...body });
  const approve = (a: { agent: Agent }, id: string) => a.agent.post(`/api/admin/adjustments/${id}/approve`).set("Origin", ORIGIN).send({});

  before(async () => {
    app = await makeApp();
    await resetAll();
    billing = await staff(app, "adj-billing@example.test", ["billing"]);
    finance = await staff(app, "adj-finance@example.test", ["finance_manager"]);
    md = await staff(app, "adj-md@example.test", ["md"]);
    cust = (await customerAgent(app)).userId;
  });
  after(async () => { await app.close(); });

  it("refund must name a purchase lot of that customer", async () => {
    assert.equal((await prepare({ kind: "refund", credits: 10 })).body.message, "SOURCE_LOT_REQUIRED");
    const goodwillLot = await giveLot(cust, "goodwill", 5, 0);
    assert.equal((await prepare({ kind: "refund", credits: 1, sourceLotId: goodwillLot.id })).status, 404);
  });

  it("refund over what the lot bought is refused", async () => {
    const lot = await giveLot(cust, "purchase", 60, 7000);
    assert.equal((await prepare({ kind: "refund", credits: 40, sourceLotId: lot.id })).status, 201);
    const res = await prepare({ kind: "refund", credits: 21, sourceLotId: lot.id });
    assert.deepEqual([res.status, res.body.message], [409, "REFUND_EXCEEDS_LOT"]);
  });

  it("an approved refund creates a refund lot at the source lot's price", async () => {
    const lot = await giveLot(cust, "purchase", 900, 6300);
    const p = await prepare({ kind: "refund", credits: 30, sourceLotId: lot.id });
    const a = await approve(finance, p.body.id);
    assert.equal(a.status, 200);
    const made = await prisma.creditLot.findFirstOrThrow({ where: { adjustmentId: p.body.id } });
    assert.deepEqual([made.source, made.credits, made.tomanPerCredit], ["refund", 30, 6300]);
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "credits.adjustment_approved", target: p.body.id, actorId: finance.id } }));
  });

  it("an approved refund takes the credits back out of the purchase, so the value is never doubled", async () => {
    cust = (await customerAgent(app)).userId;
    const lot = await giveLot(cust, "purchase", 30, 7000);
    const p = await prepare({ kind: "refund", credits: 30, sourceLotId: lot.id });
    assert.equal((await approve(finance, p.body.id)).status, 200);
    assert.deepEqual(await balanceOf(cust), { available: 30, cashable: 30, held: 0, heldForJobs: 0 });
    const sum = await prisma.ledgerEntry.aggregate({ where: { lotId: lot.id }, _sum: { change: true } });
    assert.equal(sum._sum.change, 0);
  });

  it("a refund of credits already spent from the purchase is refused at approval", async () => {
    cust = (await customerAgent(app)).userId;
    const lot = await giveLot(cust, "purchase", 60, 7000);
    await prisma.ledgerEntry.create({ data: { userId: cust, lotId: lot.id, change: -50, reason: "expire", note: "spent (test)" } });
    const p = await prepare({ kind: "refund", credits: 20, sourceLotId: lot.id });
    const a = await approve(finance, p.body.id);
    assert.deepEqual([a.status, a.body.message], [409, "LOT_ALREADY_SPENT"]);
  });

  it("goodwill is never cashable", async () => {
    const before = (await balanceOf(cust)).cashable;
    const p = await prepare({ kind: "goodwill", credits: 10 });
    await approve(finance, p.body.id);
    assert.equal((await balanceOf(cust)).cashable, before);
  });

  it("the preparer can't approve; over the limit needs md", async () => {
    const own = await md.agent.post("/api/admin/adjustments").set("Origin", ORIGIN).send({ userId: cust, kind: "goodwill", credits: 5, reason: "خودم" });
    assert.equal((await approve(md, own.body.id)).body.message, "POLICY_DENIED:money-prepare-approve");
    const big = await prepare({ kind: "goodwill", credits: 46 });
    assert.equal((await approve(finance, big.body.id)).body.message, "POLICY_DENIED:over-limit-needs-md");
    assert.equal((await approve(md, big.body.id)).status, 200);
  });

  it("approvals sent at the same moment still add up to the 30-day limit", async () => {
    const userId = (await customerAgent(app)).userId;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await prepare({ userId, kind: "goodwill", credits: 40 })).body.id);
    let sent: ReturnType<typeof approve>[] = [];
    // hold the rows so every approval gets past its first reads before any of them can finish
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM credit_adjustment WHERE "userId" = ${userId} FOR UPDATE`;
      sent = ids.map((id) => approve(finance, id));
      for (const s of sent) s.then(() => undefined, () => undefined); // supertest sends on then()
      await new Promise((r) => setTimeout(r, 1500));
    });
    const codes = (await Promise.all(sent)).map((r) => r.status).sort();
    assert.deepEqual(codes, [200, 403, 403, 403, 403]);
    assert.equal((await balanceOf(userId)).available, 40);
  });

  it("small items that add up past the 30-day limit need md", async () => {
    const other = (await customerAgent(app)).userId;
    const prep = (credits: number) => billing.agent.post("/api/admin/adjustments").set("Origin", ORIGIN).send({ userId: other, kind: "goodwill", credits, reason: "سهم" });
    assert.equal((await approve(finance, (await prep(40)).body.id)).status, 200);
    assert.equal((await approve(finance, (await prep(10)).body.id)).body.message, "POLICY_DENIED:over-limit-needs-md");
  });

  it("a second approve of the same item is refused; reject needs a reason", async () => {
    cust = (await customerAgent(app)).userId; // fresh: earlier goodwill counts toward the 30-day limit
    const p = await prepare({ kind: "goodwill", credits: 1 });
    const [a, b] = await Promise.all([approve(finance, p.body.id), approve(finance, p.body.id)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const q = await prepare({ kind: "goodwill", credits: 1 });
    assert.equal((await finance.agent.post(`/api/admin/adjustments/${q.body.id}/reject`).set("Origin", ORIGIN).send({})).body.message, "REASON_REQUIRED");
    assert.equal((await finance.agent.post(`/api/admin/adjustments/${q.body.id}/reject`).set("Origin", ORIGIN).send({ reason: "تکراری" })).status, 200);
  });

  it("billing can't approve and finance can't prepare", async () => {
    const p = await prepare({ kind: "goodwill", credits: 1 });
    assert.equal((await approve(billing, p.body.id)).status, 403);
    assert.equal((await finance.agent.post("/api/admin/adjustments").set("Origin", ORIGIN).send({ userId: cust, kind: "goodwill", credits: 1, reason: "xxx" })).status, 403);
  });
  it("whoever approves a gift sees what it can cost the company", async () => {
    const c = await customerAgent(app);
    const made = await billing.agent.post("/api/admin/adjustments").set("Origin", ORIGIN).send({ userId: c.userId, kind: "goodwill", credits: 30, reason: "دیر رسیدن کارشناس" });
    assert.equal(made.status, 201);
    const row = ((await finance.agent.get("/api/admin/adjustments?status=prepared")).body as { id: string; maxCostToman: number | null }[]).find((a) => a.id === made.body.id);
    assert.equal(row?.maxCostToman, 163_800); // 30 × 7,000 × 78%: the share with both bonuses
  });
});
