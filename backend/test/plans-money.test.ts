import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { INestApplication } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { customerAgent, makeApp, prisma } from "./helpers.js";
import { addLot, balanceOf, holdForQuote, refundQuote } from "../src/credits/ledger.js";
import { startPlanMonth } from "../src/plans/plans.js";
import { setSetting } from "../src/policy/load.js";
import { claimedRequest, jobCast, post, priceId, SOFTWARE } from "./job-helpers.js";

const DAY = 86_400_000;
const giveHome = (userId: string) => prisma.$transaction((tx) => startPlanMonth(tx, { userId, plan: "home", paymentId: randomUUID(), amountToman: 1_995_000 }));

describe("plan credits in refunds, cash-out and the welcome discount", () => {
  let app: INestApplication;
  let cast: Awaited<ReturnType<typeof jobCast>>;
  before(async () => { app = await makeApp(); cast = await jobCast(app, `plm${Date.now()}`); });
  after(async () => { await setSetting("cashout.sources", ["refund"], "test"); await app.close(); });

  it("refund of credits held from a plan lot comes back as a refund at the plan's price", async () => {
    const c = await customerAgent(app);
    await giveHome(c.userId);
    const quoteId = randomUUID();
    await prisma.$transaction(async (tx) => { await holdForQuote(tx, c.userId, 30, quoteId); await refundQuote(tx, quoteId, "test"); });
    const lot = await prisma.creditLot.findFirstOrThrow({ where: { userId: c.userId, source: "refund" } });
    assert.deepEqual([lot.credits, lot.tomanPerCredit], [30, 6650]);
  });
  it("plan credits are not cashable by default, and are with cashout.sources [refund, plan]", async () => {
    const c = await customerAgent(app);
    await giveHome(c.userId);
    assert.equal((await balanceOf(c.userId)).cashable, 0);
    await setSetting("cashout.sources", ["refund", "plan"], "test");
    assert.equal((await balanceOf(c.userId)).cashable, 300);
    await setSetting("cashout.sources", ["refund"], "test");
  });
  it("a subscriber's first quote gets no welcome discount; after the plan ends it is back", async () => {
    const c = await customerAgent(app);
    const m = await giveHome(c.userId);
    const { request } = await claimedRequest(app, cast.t1, { customer: c });
    const q1 = await post(cast.t1.agent, `/api/requests/${request.id}/quote`, { priceItemId: await priceId(SOFTWARE) });
    assert.equal(q1.status, 201, JSON.stringify(q1.body));
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: q1.body.id } })).offPercent, 0);
    await prisma.subscription.update({ where: { id: m.id }, data: { startsAt: new Date(Date.now() - 40 * DAY), endsAt: new Date(Date.now() - 10 * DAY) } });
    const q2 = await post(cast.t1.agent, `/api/requests/${request.id}/quote`, { priceItemId: await priceId(SOFTWARE) });
    assert.equal((await prisma.quote.findUniqueOrThrow({ where: { id: q2.body.id } })).offPercent, 50);
  });
});
void addLot;
