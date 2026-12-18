import "./env.js";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "./helpers.js";
import { addLot } from "../src/credits/ledger.js";

const reject = async (p: Promise<unknown>, re: RegExp) => { await assert.rejects(p, (e: Error) => re.test(String(e.message)) || re.test(String((e as { meta?: unknown }).meta ?? ""))); };

describe("plans schema", () => {
  const userId = randomUUID(), phone = `0912${String(Date.now()).slice(-7)}`;
  const reqs: string[] = [];
  const request = async () => { const r = await prisma.serviceRequest.create({ data: { code: `P-${randomUUID().slice(0, 8)}`, type: "remote", category: "x", description: "y", customerId: userId } }); reqs.push(r.id); return r.id; };
  before(async () => { await prisma.user.create({ data: { id: userId, name: "مشتری", email: `${userId}@example.test`, role: "customer" } }); });
  after(async () => {
    await prisma.subscription.deleteMany({ where: { userId } });
    await prisma.serviceRequest.deleteMany({ where: { id: { in: reqs } } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("a second normal free check for a phone is refused", async () => {
    await prisma.freeCheck.create({ data: { requestId: await request(), technicianId: randomUUID(), phone, deviceId: `d-${randomUUID().slice(0, 8)}` } });
    await reject(prisma.freeCheck.create({ data: { requestId: await request(), technicianId: randomUUID(), phone, deviceId: `d-${randomUUID().slice(0, 8)}` } }), /unique|phone/i);
  });
  it("a plan free check for the same phone and device is allowed", async () => {
    const deviceId = `d-${randomUUID().slice(0, 8)}`;
    await prisma.freeCheck.create({ data: { requestId: await request(), technicianId: randomUUID(), phone, deviceId, byPlan: true } });
    await prisma.freeCheck.create({ data: { requestId: await request(), technicianId: randomUUID(), phone, deviceId, byPlan: true } });
  });
  it("lot accepts source plan and addLot takes a given expiry", async () => {
    const expiresAt = new Date(Date.now() + 60 * 86_400_000);
    const lot = await prisma.$transaction((tx) => addLot(tx, { userId, source: "plan", credits: 300, tomanPerCredit: 6650, reason: "purchase", expiresAt }));
    assert.equal(lot.source, "plan");
    assert.equal(lot.expiresAt.getTime(), expiresAt.getTime());
  });
  it("subscription end must be after start", async () => {
    const now = new Date();
    await reject(prisma.subscription.create({ data: { userId, plan: "home", startsAt: now, endsAt: now, paymentId: randomUUID(), lotId: randomUUID() } }), /check|endsAt|subscription/i);
  });
});
