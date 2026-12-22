import { holdForQuote } from "../credits/ledger.js";
import { readSettings } from "../policy/load.js";
import type { Tx } from "./jobs.js";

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
