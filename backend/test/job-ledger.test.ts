import "./env.js";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "./helpers.js";
import { addLot, balanceOf, expireDue, holdForQuote, refundQuote, releaseQuote } from "../src/credits/ledger.js";

const DAY = 86_400_000;
const users: string[] = [];
const tx = <T>(f: (t: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<T>) => prisma.$transaction(f);
async function newUser() {
  const id = randomUUID();
  users.push(id);
  await prisma.user.create({ data: { id, name: "مشتری", email: `${id}@example.test`, role: "customer" } });
  return id;
}
async function quote(userId: string, credits: number) {
  const r = await prisma.serviceRequest.create({ data: { code: `L-${randomUUID().slice(0, 8)}`, type: "remote", category: "x", description: "y", customerId: userId } });
  return prisma.quote.create({ data: { requestId: r.id, kind: "job", customerId: userId, listCredits: Math.max(credits, 1), credits, status: "accepted", payMethod: "credits" } });
}
const lot = (userId: string, source: "purchase" | "goodwill", credits: number, price: number, days = 365) =>
  tx(async (t) => {
    const l = await addLot(t, { userId, source, credits, tomanPerCredit: price, reason: source === "purchase" ? "purchase" : "adjustment" });
    return t.creditLot.update({ where: { id: l.id }, data: { expiresAt: new Date(Date.now() + days * DAY) } });
  });

describe("job holds in the ledger", () => {
  after(async () => {
    await prisma.serviceRequest.deleteMany({ where: { customerId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  });

  it("hold takes oldest-expiry lots first and reports their Toman value", async () => {
    const u = await newUser();
    await lot(u, "purchase", 50, 6000, 300);
    await lot(u, "purchase", 20, 7000, 10);
    const q = await quote(u, 30);
    const { tomanValue } = await tx((t) => holdForQuote(t, u, 30, q.id));
    assert.equal(tomanValue, 20 * 7000 + 10 * 6000);
    assert.deepEqual(await balanceOf(u), { available: 40, cashable: 0, held: 0, heldForJobs: 30 });
  });
  it("hold more than available is refused and writes nothing", async () => {
    const u = await newUser();
    await lot(u, "purchase", 10, 7000);
    const q = await quote(u, 11);
    await assert.rejects(tx((t) => holdForQuote(t, u, 11, q.id)), /NOT_ENOUGH_CREDITS/);
    assert.equal(await prisma.ledgerEntry.count({ where: { quoteId: q.id } }), 0);
  });
  it("zero-credit hold writes nothing", async () => {
    const u = await newUser();
    const q = await quote(u, 0);
    assert.deepEqual(await tx((t) => holdForQuote(t, u, 0, q.id)), { tomanValue: 0 });
    assert.equal(await prisma.ledgerEntry.count({ where: { quoteId: q.id } }), 0);
  });
  it("release gives the credits back", async () => {
    const u = await newUser();
    await lot(u, "purchase", 40, 7000);
    const q = await quote(u, 25);
    await tx((t) => holdForQuote(t, u, 25, q.id));
    await prisma.quote.update({ where: { id: q.id }, data: { status: "not_fixed" } });
    await tx((t) => releaseQuote(t, q.id));
    assert.deepEqual(await balanceOf(u), { available: 40, cashable: 0, held: 0, heldForJobs: 0 });
  });
  it("released credits of an expired lot expire at once", async () => {
    const u = await newUser();
    const l = await lot(u, "purchase", 40, 7000);
    const q = await quote(u, 25);
    await tx((t) => holdForQuote(t, u, 25, q.id));
    await prisma.creditLot.update({ where: { id: l.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await tx((t) => releaseQuote(t, q.id));
    const sum = await prisma.ledgerEntry.aggregate({ where: { lotId: l.id }, _sum: { change: true } });
    assert.equal(sum._sum.change, 15);   // only what was never held is left, for expireDue
  });
  it("refunded credit that ran out while a job held it comes back for 30 more days; what was never held doesn't", async () => {
    const u = await newUser();
    const l = await tx((t) => addLot(t, { userId: u, source: "refund", credits: 40, tomanPerCredit: 7000, reason: "adjustment" }));
    const q = await quote(u, 25);
    await tx((t) => holdForQuote(t, u, 25, q.id));
    await prisma.creditLot.update({ where: { id: l.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await prisma.quote.update({ where: { id: q.id }, data: { status: "not_fixed" } });
    await Promise.all([tx((t) => releaseQuote(t, q.id)), expireDue(new Date())]);
    await expireDue(new Date());
    assert.deepEqual(await balanceOf(u), { available: 25, cashable: 25, held: 0, heldForJobs: 0 });
    const days = ((await prisma.creditLot.findUniqueOrThrow({ where: { id: l.id } })).expiresAt.getTime() - Date.now()) / DAY;
    assert.ok(days > 29.9 && days <= 30, String(days));
  });
  it("refund after charge returns bought credit as cashable refund at the same price", async () => {
    const u = await newUser();
    await lot(u, "purchase", 30, 6500);
    const q = await quote(u, 30);
    await tx((t) => holdForQuote(t, u, 30, q.id));
    await prisma.quote.update({ where: { id: q.id }, data: { status: "charged" } });
    await tx((t) => refundQuote(t, q.id, randomUUID()));
    const refund = await prisma.creditLot.findFirstOrThrow({ where: { userId: u, source: "refund" } });
    assert.deepEqual([refund.credits, refund.tomanPerCredit], [30, 6500]);
    assert.equal((await balanceOf(u)).cashable, 30);
  });
  it("refund of credits held from a goodwill lot comes back as goodwill", async () => {
    const u = await newUser();
    await lot(u, "goodwill", 20, 0);
    const q = await quote(u, 20);
    await tx((t) => holdForQuote(t, u, 20, q.id));
    await prisma.quote.update({ where: { id: q.id }, data: { status: "charged" } });
    await tx((t) => refundQuote(t, q.id, randomUUID()));
    const b = await balanceOf(u);
    assert.deepEqual([b.available, b.cashable], [20, 0]);
    assert.equal(await prisma.creditLot.count({ where: { userId: u, source: "goodwill" } }), 2);
  });
});
