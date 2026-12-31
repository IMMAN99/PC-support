import { prisma } from "../prisma.js";
import { lockNumber } from "../codes/codes.js";
import { addLot } from "../credits/ledger.js";
import { startPlanMonth } from "../plans/plans.js";
import { gateway } from "./gateway.js";

const PENDING_MS = 30 * 60_000;
/** How long a failed or unclear payment keeps being checked again before we stop asking the gateway. */
export const RECHECK_MS = 48 * 3_600_000;

/** Checks one payment with the gateway at the amount stored when it was created, and credits it at most once.
 *  A "failed" payment younger than 30 minutes is checked again too: a forged Status=NOK can mark it failed before the
 *  customer finishes paying on Zarinpal, and their real return must still credit them. */
export async function settlePayment(paymentId: string, onNotPaid: "failed" | "expired" = "failed", recheckFailed = false): Promise<"paid" | "failed" | "pending"> {
  const p = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!p || !p.authority) return "failed";
  if (p.status === "paid") return "paid";
  const age = Date.now() - p.createdAt.getTime();
  const recent = (p.status === "failed" || p.status === "expired") && age < (recheckFailed ? RECHECK_MS : PENDING_MS);
  if (p.status !== "pending" && !recent) return "failed";
  let v;
  try { v = await gateway().verify({ authority: p.authority, amountToman: p.amountToman }); }
  catch { return "pending"; } // no answer is not a "no": check again later
  if (!v.ok) {
    // an unclear answer (gateway trouble, not a clear "not paid") leaves it pending, until the recheck window ends
    if (v.final === false && age < RECHECK_MS) return "pending";
    await prisma.payment.updateMany({ where: { id: p.id, status: "pending" }, data: { status: onNotPaid } });
    return "failed";
  }
  return prisma.$transaction(async (tx) => {
    // one gift per number and code (design §6 rule 3). A second payment that was paid too still brings its bought credits.
    let phoneKey = p.giftCredits ? p.phoneKey : null;
    if (phoneKey) {
      await lockNumber(tx, phoneKey);
      const { phoneKey: now } = await tx.payment.findUniqueOrThrow({ where: { id: p.id }, select: { phoneKey: true } }); // the number may have changed while we waited
      if (now && now !== phoneKey) await lockNumber(tx, phoneKey = now);
    }
    const had = !!phoneKey && await tx.payment.count({ where: { id: { not: p.id }, giftCodeId: p.giftCodeId, phoneKey, status: "paid", giftCredits: { gt: 0 } } }) > 0, giftCredits = had ? 0 : p.giftCredits;
    const won = await tx.payment.updateMany({ where: { id: p.id, status: { in: ["pending", "failed", "expired"] } },
      data: { status: "paid", giftCredits, refId: v.refId, cardPanMasked: v.cardPanMasked ?? null, verifiedAt: new Date() } });
    if (won.count === 1 && p.userId && p.plan) {
      const m = await startPlanMonth(tx, { userId: p.userId, plan: p.plan, paymentId: p.id, amountToman: p.amountToman });
      await tx.auditLog.create({ data: { action: "plan.month_started", actorId: p.userId, target: m.id, details: { plan: m.plan, startsAt: m.startsAt.toISOString(), paymentId: p.id } } });
    } else if (won.count === 1 && p.userId) {
      const lot = await addLot(tx, { userId: p.userId, source: "purchase", credits: p.credits, tomanPerCredit: Math.floor(p.amountToman / p.credits),
        paymentId: p.id, reason: "purchase" });
      if (giftCredits > 0) {
        // a minute longer than the bought credits, so those are spent first: as long as they can be refunded, their part of the gift is still there
        await addLot(tx, { userId: p.userId, source: "goodwill", credits: giftCredits, tomanPerCredit: 0, giftPaymentId: p.id, reason: "purchase", expiresAt: new Date(lot.expiresAt.getTime() + 60_000) });
        await tx.auditLog.create({ data: { action: "code.used", actorId: p.userId, target: p.giftCodeId, details: { paymentId: p.id, credits: p.credits, giftCredits } } });
      }
    }
    return "paid" as const;
  });
}

/** Every 5 minutes: payments left pending over 30 minutes, e.g. the customer paid and closed the tab.
 *  Daily also (`withFailed`): failed and expired ones from the last 48 hours, in case the gateway took the money after all. */
export async function sweepPending(now: Date, withFailed = true): Promise<number> {
  const due = await prisma.payment.findMany({ where: { OR: [
    { status: "pending", createdAt: { lt: new Date(now.getTime() - PENDING_MS) } },
    ...(withFailed ? [{ status: { in: ["failed" as const, "expired" as const] }, authority: { not: null }, createdAt: { gt: new Date(now.getTime() - RECHECK_MS) } }] : []),
  ] }, select: { id: true, status: true } });
  let paid = 0;
  for (const { id, status } of due) if ((await settlePayment(id, "expired", status !== "pending")) === "paid") paid++;
  // a purchase that never happened doesn't keep the number's hash once nobody asks the gateway about it any more
  await prisma.payment.updateMany({ where: { phoneKey: { not: null }, status: { in: ["created", "failed", "expired"] }, createdAt: { lte: new Date(now.getTime() - RECHECK_MS) } }, data: { phoneKey: null } });
  return paid;
}
