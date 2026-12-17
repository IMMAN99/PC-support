import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "./helpers.js";

const reject = async (p: Promise<unknown>, re: RegExp) => { await assert.rejects(p, (e: Error) => re.test(String(e.message)) || re.test(String((e as { meta?: unknown }).meta ?? ""))); };

describe("job money schema", () => {
  let requestId: string, userId: string;
  before(async () => {
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, name: "مشتری", email: `${userId}@example.test`, role: "customer" } });
    requestId = (await prisma.serviceRequest.create({ data: { code: `T-${userId.slice(0, 8)}`, type: "remote", category: "x", description: "y", customerId: userId } })).id;
  });
  after(async () => {
    await prisma.serviceRequest.deleteMany({ where: { id: requestId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });
  const quote = (status: "sent" | "declined") => prisma.quote.create({ data: { requestId, kind: "job", listCredits: 30, credits: 30, status } });

  it("seeded price list has the four site jobs", async () => {
    const rows = await prisma.priceItem.findMany({ where: { name: { in: ["نصب یا راه‌اندازی یک نرم‌افزار", "رفع مشکل درایور یا چاپگر", "ویروس‌زدایی و پاک‌سازی سیستم", "نصب ویندوز و درایورها"] } } });
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((r) => `${r.kind}:${r.credits}`).sort(), ["onsite:90", "remote:30", "remote:30", "remote:60"]);
  });
  it("a declined quote does not block a new one", async () => {
    await quote("declined");
    await quote("sent");
  });
  it("a second live quote of the same kind on one request is refused", async () => {
    await reject(quote("sent"), /unique|quote/i);
  });
  it("ledger entries accept quoteId and job_hold", async () => {
    const lot = await prisma.creditLot.create({ data: { userId, source: "purchase", credits: 30, tomanPerCredit: 7000, expiresAt: new Date(Date.now() + 86_400_000) } });
    const e = await prisma.ledgerEntry.create({ data: { userId, lotId: lot.id, change: -10, reason: "job_hold", quoteId: randomUUID() } });
    assert.equal(e.reason, "job_hold");
  });
  it("a tech debt row can't be edited", async () => {
    const d = await prisma.techDebt.create({ data: { technicianId: randomUUID(), change: 1000, reason: "direct_job" } });
    await reject(prisma.$executeRaw`UPDATE tech_debt SET change = 1 WHERE id = ${d.id}`, /append-only/);
  });
});
