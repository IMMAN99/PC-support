import type { Tx } from "../jobs/jobs.js";
import { readSettings } from "../policy/load.js";
import { addWalletLine, lockWallet } from "./wallet.js";

/** Technician earnings (claude/Poshtiban_PC_Technician_Pay_Design.md §9 rules 1–3, 5). */

const TEHRAN_OFFSET_MIN = 210; // UTC+03:30, no daylight saving

/** Is `at` inside the night window by Tehran's clock? The window may cross midnight (22 → 7). */
export function isNight(at: Date, fromHour: number, toHour: number): boolean {
  const h = Math.floor((((at.getUTCHours() * 60 + at.getUTCMinutes() + TEHRAN_OFFSET_MIN) % 1440) + 1440) % 1440 / 60);
  return fromHour > toHour ? h >= fromHour || h < toHour : h >= fromHour && h < toHour;
}

/** Writes the one earning line of a just-charged credit quote (job: its technician; visit fee: the request's assignee). */
export async function earnFor(tx: Tx, quoteId: string): Promise<void> {
  const q = await tx.quote.findUniqueOrThrow({ where: { id: quoteId }, include: { request: { select: { assigneeId: true } } } });
  if (q.payMethod === "direct" || !q.tomanValue || !q.chargedAt) return;
  const earner = q.kind === "visit_fee" ? q.request.assigneeId : q.technicianId;
  if (!earner) return;
  if (q.kind === "visit_fee" && q.technicianId !== earner) await tx.quote.update({ where: { id: q.id }, data: { technicianId: earner } });
  await lockWallet(tx, earner);
  if (await tx.techWalletEntry.count({ where: { quoteId, reason: "job_earning" } })) return;
  const s = await readSettings(tx);
  const senior = (await tx.user.findUnique({ where: { id: earner }, select: { isSenior: true } }))?.isSenior === true;
  const at = q.doneAt ?? q.chargedAt;
  const percent = (s["pay.share_percent"] as number)
    + (senior ? s["pay.senior_bonus_percent"] as number : 0)
    + (isNight(at, s["pay.night_from_hour"] as number, s["pay.night_to_hour"] as number) ? s["pay.night_bonus_percent"] as number : 0);
  const change = Math.floor(q.tomanValue * percent / 100);
  if (change <= 0) return;
  const availableAt = new Date(at.getTime() + (s["jobs.dispute_hours"] as number) * 3_600_000);
  await addWalletLine(tx, { technicianId: earner, change, reason: "job_earning", quoteId, availableAt });
  await tx.auditLog.create({ data: { action: "wallet.earned", target: earner, details: { quoteId, change, percent } } });
}

/** A charge given back to the customer (an approved dispute, a refunded urgent fee) takes the earning back, once. */
export async function reverseEarning(tx: Tx, quoteId: string, actorId: string | null): Promise<void> {
  const e = await tx.techWalletEntry.findFirst({ where: { quoteId, reason: "job_earning" } });
  if (!e) return;
  await lockWallet(tx, e.technicianId);
  if (await tx.techWalletEntry.count({ where: { quoteId, reason: "earning_reversal" } })) return;
  await addWalletLine(tx, { technicianId: e.technicianId, change: -e.change, reason: "earning_reversal", quoteId, actorId: actorId ?? undefined });
  await tx.auditLog.create({ data: { action: "wallet.reversed", actorId, target: e.technicianId, details: { quoteId, change: -e.change } } });
}
