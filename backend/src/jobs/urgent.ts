import { ConflictException } from "@nestjs/common";
import { holdForQuote, lockUser, releaseQuote } from "../credits/ledger.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { chargeQuote, releaseLiveQuotes, type Tx } from "./jobs.js";
import { reverseEarning } from "../wallet/earnings.js";

/** Urgent option (claude/Poshtiban_PC_Urgent_Design.md): the fee is an `urgent_fee` quote held up front; urgentUntil is set while the promise runs. */

/** Starts the promise: holds the fee (unless a subscriber's priority use covers it) and sets the deadline. 409 NOT_ENOUGH_CREDITS. */
export async function startUrgent(tx: Tx, requestId: string, customerId: string, free: boolean): Promise<void> {
  const s = await readSettings(tx);
  const fee = free ? 0 : s["urgent.fee_credits"] as number;
  if (fee > 0) {
    const q = await tx.quote.create({ data: { requestId, kind: "urgent_fee", customerId, listCredits: fee, credits: fee, status: "accepted", payMethod: "credits", acceptedAt: new Date() } });
    const { tomanValue } = await holdForQuote(tx, customerId, fee, q.id);
    await tx.quote.update({ where: { id: q.id }, data: { tomanValue, creditToman: s["credits.toman"] as number } });
  }
  await tx.serviceRequest.update({ where: { id: requestId }, data: { urgentUntil: new Date(Date.now() + (s["urgent.deadline_minutes"] as number) * 60_000) } });
  await tx.auditLog.create({ data: { action: "request.urgent", actorId: customerId, target: requestId, details: { fee } } });
}

/**
 * A technician takes the request: in time the fee is charged and earns them their share, late it goes back.
 * Clearing urgentUntil is the guard: the claim, the sweep and a second claim all go through that one row, so only one of them settles the fee.
 * Runs before the wallet lock (order everywhere: request, customer, wallet).
 */
export async function settleUrgentOnClaim(tx: Tx, requestId: string, technicianId: string): Promise<void> {
  const now = new Date();
  const inTime = await tx.serviceRequest.updateMany({ where: { id: requestId, urgentUntil: { gte: now } }, data: { urgentUntil: null } });
  if (inTime.count) {
    const q = await tx.quote.findFirst({ where: { requestId, kind: "urgent_fee", status: "accepted" } });
    if (!q) return; // a subscriber's free urgent request
    await tx.quote.update({ where: { id: q.id }, data: { technicianId } });
    await chargeQuote(tx, q.id, "urgent");
    return;
  }
  const late = await tx.serviceRequest.updateMany({ where: { id: requestId, urgentUntil: { lt: now } }, data: { urgentUntil: null } });
  if (late.count) await missed(tx, requestId);
}

async function missed(tx: Tx, requestId: string): Promise<void> {
  await releaseLiveQuotes(tx, requestId, ["urgent_fee"]);
  await tx.auditLog.create({ data: { action: "request.urgent_missed", target: requestId } });
}

/** Gives a charged urgent fee back as credit and takes the technician's share back, once. */
export async function refundUrgent(tx: Tx, requestId: string, actorId: string | null): Promise<void> {
  const q = await tx.quote.findFirst({ where: { requestId, kind: "urgent_fee", status: "charged", refundedAt: null } });
  if (!q || !(await tx.quote.updateMany({ where: { id: q.id, refundedAt: null }, data: { refundedAt: new Date() } })).count) return;
  await releaseQuote(tx, q.id); // back into the lots it came from: bought credit stays bought credit
  await reverseEarning(tx, q.id, actorId);
  await tx.auditLog.create({ data: { action: "request.urgent_refunded", actorId, target: requestId, details: { quoteId: q.id, credits: q.credits } } });
}

/** The technician who answered in time gives the request back before starting, or passes it on to a senior: refund, then the promise starts again. Anyone later: the promise was kept, no change.
 *  `again` false: only the refund, no new promise. */
export async function restartUrgent(tx: Tx, requestId: string, leavingId: string, actorId: string | null, again = true): Promise<void> {
  await tx.$queryRaw`SELECT id FROM service_request WHERE id = ${requestId} FOR UPDATE`;
  const r = await tx.serviceRequest.findUniqueOrThrow({ where: { id: requestId }, include: { quotes: { where: { kind: "urgent_fee" } } } });
  if (!r.urgent || !r.customerId) return;
  const free = r.quotes.length === 0; // a subscriber's
  if (free && !again) return;
  if (!free && !r.quotes.some((q) => q.status === "charged" && !q.refundedAt && q.technicianId === leavingId)) return;
  await lockUser(tx, r.customerId); // before the wallet lock in the refund; the new hold needs it after
  await refundUrgent(tx, requestId, actorId);
  if (!again) return;
  try { await startUrgent(tx, requestId, r.customerId, free); }
  catch (e) {
    if (!(e instanceof ConflictException)) throw e;
    // too little credit (the fee was raised meanwhile): on top of the queue, but no fee and no promise
    await tx.quote.deleteMany({ where: { requestId, kind: "urgent_fee", status: "accepted" } });
  }
}

/** Every minute: requests nobody took in time get their fee back; they stay on top of the queue. */
export async function sweepUrgent(now: Date): Promise<number> {
  const due = await prisma.serviceRequest.findMany({ where: { status: { in: ["new", "escalated"] }, urgentUntil: { lt: now } }, select: { id: true } });
  let n = 0;
  for (const { id } of due) {
    const won = await prisma.$transaction(async (tx) => {
      const { count } = await tx.serviceRequest.updateMany({ where: { id, status: { in: ["new", "escalated"] }, urgentUntil: { lt: now } }, data: { urgentUntil: null } });
      if (count) await missed(tx, id);
      return count;
    }).catch((e) => { console.error(`Urgent sweep: request ${id} not settled:`, e instanceof Error ? e.message : "error"); return 0; }); // the rest still go; tried again next minute
    n += won;
  }
  return n;
}
