import type { Tx } from "../jobs/jobs.js";
import { creditPriceOf } from "../credits/pricing.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { addWalletLine, lockWallet } from "./wallet.js";

/** Technician earnings (claude/Poshtiban_PC_Technician_Pay_Design.md §9 rules 1–3, 5). */

const TEHRAN_OFFSET_MIN = 210; // UTC+03:30, no daylight saving

/** Is `at` inside the night window by Tehran's clock? The window may cross midnight (22 → 7). */
export function isNight(at: Date, fromHour: number, toHour: number): boolean {
  const h = Math.floor((((at.getUTCHours() * 60 + at.getUTCMinutes() + TEHRAN_OFFSET_MIN) % 1440) + 1440) % 1440 / 60);
  return fromHour > toHour ? h >= fromHour || h < toHour : h >= fromHour && h < toHour;
}

type GiftLot = { id: string; adjustmentId: string | null; giftPaymentId: string | null };
/** Which of these gift lots `earner` prepared or approved, or gave with a code they made or started. A gift that came back with a refund is a new lot: it is followed to the job it came from, and so on.
 *  `price`: for a gift of a code, the credit price on the day of that purchase; the lowest one if the job it came back from used several. */
async function traceGifts(db: Tx | typeof prisma, lots: GiftLot[], earner: string): Promise<{ own: Set<string>; price: Map<string, number> }> {
  const own = new Set<string>(), price = new Map<string, number>();
  let trail = lots.map((lot) => ({ first: lot.id, lot }));
  while (trail.length) {
    const ids = trail.map((t) => t.lot.adjustmentId).filter((x): x is string => !!x);
    const given = new Set((await db.creditAdjustment.findMany({ where: { id: { in: ids }, OR: [{ preparedBy: earner }, { approvedBy: earner }] }, select: { id: true } })).map((a) => a.id));
    const byCode = trail.map((t) => t.lot.giftPaymentId).filter((x): x is string => !!x);
    const bought = new Map((byCode.length ? await db.payment.findMany({ where: { id: { in: byCode } }, include: { giftCode: true } }) : []).map((p) => [p.id, p]));
    for (const p of bought.values()) if (p.giftCode?.madeBy === earner || p.giftCode?.startedBy === earner) given.add(p.id);
    for (const t of trail) { const p = bought.get(t.lot.giftPaymentId ?? ""); if (p) price.set(t.first, Math.min(price.get(t.first) ?? Infinity, creditPriceOf(p))); }
    for (const t of trail) if (given.has(t.lot.adjustmentId ?? t.lot.giftPaymentId ?? "")) own.add(t.first);
    const back = trail.filter((t) => !t.lot.adjustmentId && !t.lot.giftPaymentId && !own.has(t.first));
    const from = await db.ledgerEntry.findMany({ where: { lotId: { in: back.map((t) => t.lot.id) }, reason: "adjustment", change: { gt: 0 }, quoteId: { not: null } }, select: { lotId: true, quoteId: true } });
    const holds = await db.ledgerEntry.findMany({ where: { quoteId: { in: from.map((f) => f.quoteId as string) }, reason: "job_hold", lot: { source: "goodwill" } }, select: { quoteId: true, lot: { select: { id: true, adjustmentId: true, giftPaymentId: true } } } });
    trail = back.flatMap((t) => from.filter((f) => f.lotId === t.lot.id).flatMap((f) => holds.filter((h) => h.quoteId === f.quoteId).map((h) => ({ first: t.first, lot: h.lot }))));
  }
  return { own, price };
}

/** What the gift credit in each quote counts for `earner`: its full price on the day the customer accepted, paid by the company; nothing for gifts they prepared or approved themselves.
 *  The gift of a code never counts for more than a credit cost on the day it was bought with: a higher price later must not make a job that never happened pay. */
export async function giftToman(db: Tx | typeof prisma, quoteIds: string[], earner: string): Promise<Map<string, number>> {
  const holds = await db.ledgerEntry.findMany({ where: { quoteId: { in: quoteIds }, reason: "job_hold", lot: { source: "goodwill" } }, select: { quoteId: true, change: true, lot: { select: { id: true, adjustmentId: true, giftPaymentId: true } } } });
  const { own, price } = await traceGifts(db, holds.map((h) => h.lot), earner);
  const toman = new Map((await db.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, creditToman: true } })).map((q) => [q.id, q.creditToman]));
  const out = new Map<string, number>();
  for (const h of holds) if (h.quoteId && !own.has(h.lot.id)) out.set(h.quoteId, (out.get(h.quoteId) ?? 0) - h.change * Math.min(toman.get(h.quoteId)!, price.get(h.lot.id) ?? Infinity));
  return out;
}

async function sharePercent(db: Tx | typeof prisma, s: Awaited<ReturnType<typeof readSettings>>, earner: string, at: Date): Promise<number> {
  const senior = (await db.user.findUnique({ where: { id: earner }, select: { isSenior: true } }))?.isSenior === true;
  return (s["pay.share_percent"] as number) + (senior ? s["pay.senior_bonus_percent"] as number : 0)
    + (isNight(at, s["pay.night_from_hour"] as number, s["pay.night_to_hour"] as number) ? s["pay.night_bonus_percent"] as number : 0);
}

/** What each accepted service paid with credits brings its technician if it is finished now (by day; the night bonus follows the real time). */
export async function payToman(requestId: string): Promise<Map<string, number>> {
  const lines = await prisma.quote.findMany({ where: { requestId, kind: "job", status: "accepted", payMethod: "credits", technicianId: { not: null } } });
  const s = await readSettings(), out = new Map<string, number>();
  for (const q of lines) {
    const gift = (await giftToman(prisma, [q.id], q.technicianId!)).get(q.id) ?? 0;
    out.set(q.id, Math.floor(((q.tomanValue ?? 0) + gift) * await sharePercent(prisma, s, q.technicianId!, new Date()) / 100));
  }
  return out;
}

/** Writes the one earning line of a just-charged credit quote (job: its technician; visit fee: the request's assignee). */
export async function earnFor(tx: Tx, quoteId: string): Promise<void> {
  const q = await tx.quote.findUniqueOrThrow({ where: { id: quoteId }, include: { request: { select: { assigneeId: true } } } });
  if (q.payMethod === "direct" || !q.chargedAt) return;
  const earner = q.kind === "visit_fee" ? q.request.assigneeId : q.technicianId;
  if (!earner) return;
  const value = (q.tomanValue ?? 0) + ((await giftToman(tx, [quoteId], earner)).get(quoteId) ?? 0);
  if (!value) return;
  if (q.kind === "visit_fee" && q.technicianId !== earner) await tx.quote.update({ where: { id: q.id }, data: { technicianId: earner } });
  await lockWallet(tx, earner);
  if (await tx.techWalletEntry.count({ where: { quoteId, reason: "job_earning" } })) return;
  const s = await readSettings(tx);
  const at = q.doneAt ?? q.chargedAt;
  const percent = await sharePercent(tx, s, earner, at);
  const change = Math.floor(value * percent / 100);
  if (change <= 0) return;
  const availableAt = new Date((q.toldAt ?? at).getTime() + (s["jobs.dispute_hours"] as number) * 3_600_000);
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
