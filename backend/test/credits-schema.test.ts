import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "./helpers.js";
import { config, productionProblems } from "../src/config.js";
import { SETTING_KEYS } from "../src/policy/load.js";

const reject = async (p: Promise<unknown>, re: RegExp) => { await assert.rejects(p, (e: Error) => re.test(String(e.message)) || re.test(String((e as { meta?: unknown }).meta ?? ""))); };

describe("credits schema", () => {
  let userId: string, lotId: string, entryId: string;
  before(async () => {
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, name: "خریدار", email: `${userId}@example.test`, role: "customer" } });
    const lot = await prisma.creditLot.create({ data: { userId, source: "purchase", credits: 60, tomanPerCredit: 7000, expiresAt: new Date(Date.now() + 365 * 86_400_000) } });
    lotId = lot.id;
    entryId = (await prisma.ledgerEntry.create({ data: { userId, lotId, change: 60, reason: "purchase" } })).id;
  });
  after(async () => { await prisma.user.deleteMany({ where: { id: userId } }); });

  it("ledger_entry update is refused", async () => {
    await reject(prisma.$executeRaw`UPDATE ledger_entry SET change = 999 WHERE id = ${entryId}`, /append-only/);
  });
  it("ledger_entry delete is refused", async () => {
    await reject(prisma.$executeRaw`DELETE FROM ledger_entry WHERE id = ${entryId}`, /append-only/);
  });
  it("lot credits must be positive", async () => {
    await reject(prisma.creditLot.create({ data: { userId, source: "goodwill", credits: 0, tomanPerCredit: 0, expiresAt: new Date() } }), /check|credit_lot/i);
  });
  it("a second open cashout for one user is refused", async () => {
    const base = { userId, credits: 10, amountToman: 70000, sheba: "IR000000000000000000000000", holderName: "خریدار" };
    await prisma.cashout.create({ data: { ...base, status: "requested" } });
    await reject(prisma.cashout.create({ data: { ...base, status: "prepared" } }), /unique|cashout/i);
  });
  it("deleting the user keeps money rows with userId null", async () => {
    const other = randomUUID();
    await prisma.user.create({ data: { id: other, name: "x", email: `${other}@example.test`, role: "customer" } });
    const l = await prisma.creditLot.create({ data: { userId: other, source: "purchase", credits: 5, tomanPerCredit: 7000, expiresAt: new Date() } });
    const e = await prisma.ledgerEntry.create({ data: { userId: other, lotId: l.id, change: 5, reason: "purchase" } });
    await prisma.user.delete({ where: { id: other } });
    assert.equal((await prisma.ledgerEntry.findUniqueOrThrow({ where: { id: e.id } })).userId, null);
    assert.equal((await prisma.creditLot.findUniqueOrThrow({ where: { id: l.id } })).userId, null);
  });
  it("setting cashout.sources accepts refund/purchase only", () => {
    const v = SETTING_KEYS["cashout.sources"].valid;
    assert.equal(v(["refund"]), true);
    assert.equal(v(["refund", "purchase"]), true);
    assert.equal(v(["gift"]), false);
    assert.equal(v("refund"), false);
    assert.deepEqual(SETTING_KEYS["cashout.sources"].default, ["refund"]);
    assert.equal(SETTING_KEYS["limits.cashout_toman"].default, 2_000_000);
  });
  it("launch checks refuse the fake gateway and zarinpal without a merchant id", () => {
    assert.ok(productionProblems({ ...config, paymentGateway: "fake" }).some((p) => p.includes("PAYMENT_GATEWAY")));
    assert.ok(productionProblems({ ...config, paymentGateway: "zarinpal", zarinpalMerchantId: "" }).some((p) => p.includes("ZARINPAL_MERCHANT_ID")));
    assert.ok(!productionProblems({ ...config, paymentGateway: "zarinpal", zarinpalMerchantId: "x" }).some((p) => /PAYMENT_GATEWAY|ZARINPAL/.test(p)));
  });
});
