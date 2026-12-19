import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { prisma } from "./helpers.js";
import { walletOf } from "../src/wallet/wallet.js";
import { SETTING_KEYS } from "../src/policy/load.js";

const reject = async (p: Promise<unknown>, re: RegExp) => { await assert.rejects(p, (e: Error) => re.test(String(e.message)) || re.test(String((e as { meta?: unknown }).meta ?? ""))); };
const HOUR = 3_600_000;

describe("wallet schema", () => {
  let customerId: string, requestId: string;
  before(async () => {
    customerId = randomUUID();
    await prisma.user.create({ data: { id: customerId, name: "مشتری", email: `${customerId}@example.test`, role: "customer" } });
    requestId = (await prisma.serviceRequest.create({ data: { code: `W-${customerId.slice(0, 8)}`, type: "remote", category: "x", description: "y", customerId } })).id;
  });
  after(async () => {
    await prisma.serviceRequest.deleteMany({ where: { id: requestId } });
    await prisma.user.deleteMany({ where: { id: customerId } });
  });

  it("a wallet line can't be edited", async () => {
    const l = await prisma.techWalletEntry.create({ data: { technicianId: randomUUID(), change: 1000, reason: "repayment" } });
    await reject(prisma.$executeRaw`UPDATE tech_wallet_entry SET change = 1 WHERE id = ${l.id}`, /append-only/);
  });
  it("zero change refused", async () => {
    await reject(prisma.techWalletEntry.create({ data: { technicianId: randomUUID(), change: 0, reason: "repayment" } }), /check|change/i);
  });
  it("one open payout per technician", async () => {
    const technicianId = randomUUID();
    const p = { technicianId, amountToman: 500000, sheba: "IR000000000000000000000000", shebaHolder: "علی" };
    await prisma.techPayout.create({ data: p });
    await reject(prisma.techPayout.create({ data: p }), /unique|P2002|tech_payout/i);
    await prisma.techPayout.create({ data: { ...p, status: "paid" } });
  });
  it("walletOf: waiting earnings don't count as available", async () => {
    const t = randomUUID();
    await prisma.techWalletEntry.create({ data: { technicianId: t, change: 441000, reason: "job_earning", availableAt: new Date(Date.now() + HOUR) } });
    await prisma.techWalletEntry.create({ data: { technicianId: t, change: -95000, reason: "direct_job_share" } });
    assert.deepEqual(await walletOf(prisma, t), { available: -95000, waiting: 441000, total: 346000 });
    assert.deepEqual(await walletOf(prisma, t, new Date(Date.now() + 2 * HOUR)), { available: 346000, waiting: 0, total: 346000 });
  });
  it("an earning whose quote has an open dispute stays waiting after availableAt", async () => {
    const t = randomUUID();
    const q = await prisma.quote.create({ data: { requestId, kind: "job", listCredits: 90, credits: 90, status: "charged", technicianId: t } });
    await prisma.techWalletEntry.create({ data: { technicianId: t, change: 441000, reason: "job_earning", quoteId: q.id, availableAt: new Date(Date.now() - HOUR) } });
    const d = await prisma.dispute.create({ data: { quoteId: q.id, reason: "کار نکرد" } });
    assert.deepEqual(await walletOf(prisma, t), { available: 0, waiting: 441000, total: 441000 });
    await prisma.dispute.update({ where: { id: d.id }, data: { status: "rejected" } });
    assert.deepEqual(await walletOf(prisma, t), { available: 441000, waiting: 0, total: 441000 });
  });
  it("migration moves debts with the sign flipped; per-technician totals match", async () => {
    const sql = readFileSync(new URL("../../prisma/migrations/20261219090000_tech_wallet/migration.sql", import.meta.url), "utf8");
    const move = sql.slice(sql.indexOf('INSERT INTO "tech_wallet_entry"'), sql.indexOf('FROM "tech_debt";') + 'FROM "tech_debt";'.length);
    const [a, b] = [randomUUID(), randomUUID()];
    const rolled = new Error("rolled back");
    await assert.rejects(prisma.$transaction(async (tx) => {
      // an old-shape tech_debt (+ owed, − repaid) shadowing nothing: it lives only in this transaction
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE "tech_debt" ("id" TEXT, "technicianId" TEXT, "change" INT, "reason" TEXT, "quoteId" TEXT, "bankRef" TEXT, "actorId" TEXT, "note" TEXT, "createdAt" TIMESTAMP(3) DEFAULT now()) ON COMMIT DROP`);
      await tx.$executeRawUnsafe(`INSERT INTO "tech_debt" ("id","technicianId","change","reason","bankRef") VALUES ('${randomUUID()}','${a}',94500,'direct_job',NULL),('${randomUUID()}','${a}',-40000,'repayment','REF-1'),('${randomUUID()}','${b}',630000,'dispute_refund',NULL)`);
      await tx.$executeRawUnsafe(move);
      const rows = await tx.techWalletEntry.findMany({ where: { technicianId: { in: [a, b] } } });
      const sum = (t: string) => rows.filter((r) => r.technicianId === t).reduce((n, r) => n + r.change, 0);
      assert.deepEqual([sum(a), sum(b)], [-54500, -630000]);
      assert.deepEqual(rows.map((r) => r.reason).sort(), ["direct_job_share", "dispute_refund", "repayment"]);
      assert.equal(rows.find((r) => r.reason === "repayment")?.bankRef, "REF-1");
      throw rolled;
    }), (e) => e === rolled);
    assert.equal(await prisma.techWalletEntry.count({ where: { technicianId: { in: [a, b] } } }), 0);
  });
  it("pay settings are bounded: percentages 0–100, hours 0–23", () => {
    for (const k of ["pay.share_percent", "pay.senior_bonus_percent", "pay.night_bonus_percent"] as const) assert.deepEqual([100, 101].map((v) => SETTING_KEYS[k].valid(v)), [true, false], k);
    for (const k of ["pay.night_from_hour", "pay.night_to_hour"] as const) assert.deepEqual([23, 24].map((v) => SETTING_KEYS[k].valid(v)), [true, false], k);
  });
});
