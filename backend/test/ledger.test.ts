import "./env.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "./helpers.js";
import { addLot, balanceOf, expireDue, holdCashable, releaseHold, writeOffAll } from "../src/credits/ledger.js";
import { setSetting } from "../src/policy/load.js";

const DAY = 86_400_000;
const users: string[] = [];
async function newUser() {
  const id = randomUUID();
  users.push(id);
  await prisma.user.create({ data: { id, name: "مشتری", email: `${id}@example.test`, role: "customer" } });
  return id;
}
const tx = <T>(f: (t: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<T>) => prisma.$transaction(f);
async function cashout(userId: string) {
  return prisma.cashout.create({ data: { userId, credits: 1, amountToman: 1, sheba: "IR000000000000000000000000", holderName: "x", status: "cancelled" } });
}

describe("credit ledger", () => {
  before(async () => { await prisma.setting.deleteMany({ where: { key: "cashout.sources" } }); });
  beforeEach(async () => { await prisma.setting.deleteMany({ where: { key: "cashout.sources" } }); });
  after(async () => { await prisma.setting.deleteMany({ where: { key: "cashout.sources" } }); await prisma.user.deleteMany({ where: { id: { in: users } } }); });

  it("balance equals sum of entries over random sequences, never negative", async () => {
    const u = await newUser();
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    let expected = 0;
    const holds: string[] = [];
    for (let i = 0; i < 120; i++) {
      const op = rnd(3);
      if (op === 0) { const c = 1 + rnd(50); await tx((t) => addLot(t, { userId: u, source: "refund", credits: c, tomanPerCredit: 7000, reason: "adjustment" })); expected += c; }
      else if (op === 1 && expected > 0) {
        const c = 1 + rnd(expected); const co = await cashout(u);
        await tx((t) => holdCashable(t, u, c, co.id)); expected -= c; holds.push(co.id);
      } else if (op === 2 && holds.length) {
        const id = holds.splice(rnd(holds.length), 1)[0];
        const held = await prisma.ledgerEntry.aggregate({ where: { cashoutId: id, reason: "cashout_hold" }, _sum: { change: true } });
        await tx((t) => releaseHold(t, id)); expected += -(held._sum.change ?? 0);
      }
      const b = await balanceOf(u);
      assert.ok(b.available >= 0);
      assert.equal(b.available, expected, `step ${i}`);
    }
  });

  it("hold takes oldest expiry first and prices from those lots", async () => {
    const u = await newUser();
    await tx((t) => addLot(t, { userId: u, source: "refund", credits: 10, tomanPerCredit: 7000, reason: "adjustment" }));
    const older = await tx((t) => addLot(t, { userId: u, source: "refund", credits: 10, tomanPerCredit: 6300, reason: "adjustment" }));
    await prisma.creditLot.update({ where: { id: older.id }, data: { expiresAt: new Date(Date.now() + 10 * DAY) } });
    const co = await cashout(u);
    const r = await tx((t) => holdCashable(t, u, 12, co.id));
    assert.equal(r.amountToman, 10 * 6300 + 2 * 7000);
  });

  it("hold refuses above cashable with NOT_ENOUGH_CASHABLE", async () => {
    const u = await newUser();
    await tx((t) => addLot(t, { userId: u, source: "refund", credits: 5, tomanPerCredit: 7000, reason: "adjustment" }));
    const co = await cashout(u);
    await assert.rejects(tx((t) => holdCashable(t, u, 6, co.id)), /NOT_ENOUGH_CASHABLE/);
  });

  it("bought credit is not cashable while cashout.sources = [refund], and cashable at its paid price after adding purchase", async () => {
    const u = await newUser();
    await tx((t) => addLot(t, { userId: u, source: "purchase", credits: 900, tomanPerCredit: 6300, reason: "purchase" }));
    await tx((t) => addLot(t, { userId: u, source: "goodwill", credits: 20, tomanPerCredit: 0, reason: "adjustment" }));
    assert.deepEqual(await balanceOf(u), { available: 920, cashable: 0, held: 0, heldForJobs: 0 });
    await setSetting("cashout.sources", ["refund", "purchase"], "test");
    assert.equal((await balanceOf(u)).cashable, 900);
    const co = await cashout(u);
    assert.equal((await tx((t) => holdCashable(t, u, 100, co.id))).amountToman, 630_000);
  });

  it("refunded credits released after their expiry stay for 30 more days", async () => {
    const u = await newUser();
    const lot = await tx((t) => addLot(t, { userId: u, source: "refund", credits: 10, tomanPerCredit: 7000, reason: "adjustment" }));
    const co = await cashout(u);
    await tx((t) => holdCashable(t, u, 10, co.id));
    await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await tx((t) => releaseHold(t, co.id));
    assert.equal((await balanceOf(u)).available, 10);
    const sum = await prisma.ledgerEntry.aggregate({ where: { lotId: lot.id }, _sum: { change: true } });
    assert.equal(sum._sum.change, 10);
  });

  it("held credits are not expired by the daily run; free ones are", async () => {
    const u = await newUser();
    const lot = await tx((t) => addLot(t, { userId: u, source: "refund", credits: 10, tomanPerCredit: 7000, reason: "adjustment" }));
    const co = await cashout(u);
    await tx((t) => holdCashable(t, u, 4, co.id));
    await prisma.creditLot.update({ where: { id: lot.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expireDue(new Date());
    const entries = await prisma.ledgerEntry.findMany({ where: { lotId: lot.id, reason: "expire" } });
    assert.deepEqual(entries.map((e) => e.change), [-6]);
    await expireDue(new Date()); // idempotent
    assert.equal(await prisma.ledgerEntry.count({ where: { lotId: lot.id, reason: "expire" } }), 1);
  });

  it("two concurrent holds: one NOT_ENOUGH_CASHABLE", async () => {
    const u = await newUser();
    await tx((t) => addLot(t, { userId: u, source: "refund", credits: 10, tomanPerCredit: 7000, reason: "adjustment" }));
    const [a, b] = [await cashout(u), await cashout(u)];
    const res = await Promise.allSettled([tx((t) => holdCashable(t, u, 8, a.id)), tx((t) => holdCashable(t, u, 8, b.id))]);
    assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
    assert.match(String((res.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message), /NOT_ENOUGH_CASHABLE/);
  });

  it("writeOffAll leaves nothing", async () => {
    const u = await newUser();
    await tx((t) => addLot(t, { userId: u, source: "purchase", credits: 60, tomanPerCredit: 7000, reason: "purchase" }));
    await tx((t) => writeOffAll(t, u, "حذف حساب"));
    assert.equal((await balanceOf(u)).available, 0);
  });
});
