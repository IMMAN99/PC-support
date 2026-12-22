import { holdForQuote } from "../credits/ledger.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { chargeQuote, releaseLiveQuotes, type Tx } from "./jobs.js";

/** Urgent option (claude/Poshtiban_PC_Urgent_Design.md): the fee is an `urgent_fee` quote held up front; urgentUntil is set while the promise runs. */

/** Starts the promise: holds the fee (unless a subscriber's priority use covers it) and sets the deadline. 409 NOT_ENOUGH_CREDITS. */
export async function startUrgent(tx: Tx, requestId: string, customerId: string, phone: string | null, free: boolean): Promise<void> {
  const s = await readSettings();
  const fee = free ? 0 : s["urgent.fee_credits"] as number;
  if (fee > 0) {
    const q = await tx.quote.create({ data: { requestId, kind: "urgent_fee", customerId, phone, listCredits: fee, credits: fee, status: "accepted", payMethod: "credits", acceptedAt: new Date() } });
    const { tomanValue } = await holdForQuote(tx, customerId, fee, q.id);
    await tx.quote.update({ where: { id: q.id }, data: { tomanValue } });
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

/** Every minute: requests nobody took in time get their fee back; they stay on top of the queue. */
export async function sweepUrgent(now: Date): Promise<number> {
  const due = await prisma.serviceRequest.findMany({ where: { status: "new", urgentUntil: { lt: now } }, select: { id: true } });
  let n = 0;
  for (const { id } of due) {
    const won = await prisma.$transaction(async (tx) => {
      const { count } = await tx.serviceRequest.updateMany({ where: { id, status: "new", urgentUntil: { lt: now } }, data: { urgentUntil: null } });
      if (count) await missed(tx, id);
      return count;
    }).catch((e) => { console.error(`Urgent sweep: request ${id} not settled:`, e instanceof Error ? e.message : "error"); return 0; }); // the rest still go; tried again next minute
    n += won;
  }
  return n;
}
