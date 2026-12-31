import { ConflictException } from "@nestjs/common";
import type { CreditLot, LedgerReason, LotSource, Prisma } from "../generated/prisma/client.js";
import { prisma } from "../prisma.js";
import { readSettings } from "../policy/load.js";
import { uncoveredQuotes } from "../wallet/wallet.js";

/** The credit ledger (claude/Poshtiban_PC_Credits_Payments_Design.md §8): lots arrive, signed entries change them, nothing is edited.
 *  A lot's remaining credits = the sum of its entries; a customer's balance = the sum over their non-expired lots. */
type Tx = Prisma.TransactionClient;
const YEAR_MS = 365 * 86_400_000;
/** Refunded money that ran out while the company or a job held it can be used or asked for again this long. */
const GRACE_MS = 30 * 86_400_000;
const OPEN_CASHOUT = ["requested", "prepared", "approved"] as const;

/** Serialises every balance change of one customer, so two holds can't both spend the same credits. */
export const lockUser = (tx: Tx, userId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`credits:${userId}`}))`;

async function remaining(db: Tx | typeof prisma, where: Prisma.CreditLotWhereInput) {
  const lots = await db.creditLot.findMany({ where, orderBy: [{ expiresAt: "asc" }, { createdAt: "asc" }] });
  const sums = await db.ledgerEntry.groupBy({ by: ["lotId"], where: { lotId: { in: lots.map((l) => l.id) } }, _sum: { change: true } });
  const left = new Map(sums.map((s) => [s.lotId, s._sum.change ?? 0]));
  return lots.map((lot) => ({ lot, left: left.get(lot.id) ?? 0 })).filter((x) => x.left > 0);
}

export async function cashoutSources(db: Tx | typeof prisma = prisma): Promise<string[]> {
  return (await readSettings(db))["cashout.sources"] as string[];
}

/**
 * Lots refunded for a job paid straight to its technician who has not covered it yet (uncoveredQuotes), with that job's quote id: usable, not
 * cashable. The lot's own arrival entry carries the quote id; a refund of a job paid with such a lot hands it on (refundQuote).
 */
async function uncoveredLots(db: Tx | typeof prisma, userId: string): Promise<Map<string, string>> {
  const rows = await db.ledgerEntry.findMany({ where: { userId, reason: "adjustment", change: { gt: 0 }, quoteId: { not: null } }, select: { lotId: true, quoteId: true } });
  const open = new Set(await uncoveredQuotes(db, rows.map((r) => r.quoteId as string)));
  return new Map(rows.filter((r) => open.has(r.quoteId as string)).map((r) => [r.lotId, r.quoteId as string]));
}

export async function balanceOf(userId: string, db: Tx | typeof prisma = prisma): Promise<{ available: number; cashable: number; held: number; heldForJobs: number }> {
  const now = new Date();
  const live = await remaining(db, { userId, expiresAt: { gt: now } });
  const sources = await cashoutSources(db);
  const uncovered = await uncoveredLots(db, userId);
  const held = await db.cashout.aggregate({ where: { userId, status: { in: [...OPEN_CASHOUT] } }, _sum: { credits: true } });
  const jobs = await db.quote.aggregate({ where: { customerId: userId, status: { in: ["accepted", "done"] }, payMethod: "credits" }, _sum: { credits: true } });
  return {
    available: live.reduce((n, x) => n + x.left, 0),
    cashable: live.filter((x) => sources.includes(x.lot.source) && !uncovered.has(x.lot.id)).reduce((n, x) => n + x.left, 0),
    held: held._sum.credits ?? 0,
    heldForJobs: jobs._sum.credits ?? 0,
  };
}

export async function addLot(tx: Tx, l: { userId: string; source: LotSource; credits: number; tomanPerCredit: number; paymentId?: string;
  adjustmentId?: string; actorId?: string; reason: LedgerReason; expiresAt?: Date; quoteId?: string; giftPaymentId?: string }): Promise<CreditLot> {
  const lot = await tx.creditLot.create({ data: { userId: l.userId, source: l.source, credits: l.credits, tomanPerCredit: l.tomanPerCredit,
    expiresAt: l.expiresAt ?? new Date(Date.now() + YEAR_MS), paymentId: l.paymentId, adjustmentId: l.adjustmentId, giftPaymentId: l.giftPaymentId } });
  await tx.ledgerEntry.create({ data: { userId: l.userId, lotId: lot.id, change: l.credits, reason: l.reason, actorId: l.actorId, quoteId: l.quoteId } });
  return lot;
}

/** Takes `credits` back out of one lot (a refund replaces bought credit; it never adds to it). 409 if they were already spent. */
export async function takeBack(tx: Tx, l: { userId: string; lotId: string; credits: number; actorId: string; note: string }): Promise<void> {
  await lockUser(tx, l.userId);
  const [left] = await remaining(tx, { id: l.lotId, userId: l.userId });
  if (!left || left.left < l.credits) throw new ConflictException("LOT_ALREADY_SPENT");
  await tx.ledgerEntry.create({ data: { userId: l.userId, lotId: l.lotId, change: -l.credits, reason: "adjustment", actorId: l.actorId, note: l.note } });
}

/** A purchase went back to the customer as money, in part or in full (its refunds are approved already): the same part of the gift that came with it goes, as far as it isn't spent.
 *  Counted over all its refunds, so many small ones take no more than one big one. */
export async function takeGift(tx: Tx, l: { userId: string; lotId: string; actorId: string }): Promise<void> {
  const bought = await tx.creditLot.findUniqueOrThrow({ where: { id: l.lotId }, select: { credits: true, paymentId: true } });
  const gift = bought.paymentId ? await tx.creditLot.findUnique({ where: { giftPaymentId: bought.paymentId }, include: { entries: { select: { change: true, reason: true, quoteId: true } } } }) : null;
  if (!gift) return;
  const refunded = (await tx.creditAdjustment.aggregate({ where: { sourceLotId: l.lotId, kind: "refund", status: "approved" }, _sum: { credits: true } }))._sum.credits ?? 0;
  const taken = -gift.entries.filter((e) => e.reason === "adjustment" && e.change < 0).reduce((n, e) => n + e.change, 0), left = gift.entries.reduce((n, e) => n + e.change, 0);
  const due = Math.ceil(gift.credits * refunded / bought.credits) - taken;
  if (due > left && await tx.quote.count({ where: { id: { in: gift.entries.flatMap((e) => e.reason === "job_hold" && e.quoteId ? [e.quoteId] : []) }, status: { in: ["accepted", "done"] } } })) throw new ConflictException("GIFT_IN_JOB"); // it may come back when that job ends
  const change = Math.min(due, left);
  if (change > 0) await tx.ledgerEntry.create({ data: { userId: l.userId, lotId: gift.id, change: -change, reason: "adjustment", actorId: l.actorId, note: "هدیهٔ خریدی که برگشت" } });
}

/** Holds `credits` of cashable credit for a cash-out, oldest expiry first; the cash-out pays what was paid for those lots. */
export async function holdCashable(tx: Tx, userId: string, credits: number, cashoutId: string): Promise<{ amountToman: number }> {
  await lockUser(tx, userId);
  const sources = await cashoutSources(tx);
  const uncovered = await uncoveredLots(tx, userId);
  const lots = (await remaining(tx, { userId, expiresAt: { gt: new Date() } })).filter((x) => sources.includes(x.lot.source) && !uncovered.has(x.lot.id));
  if (lots.reduce((n, x) => n + x.left, 0) < credits) throw new ConflictException("NOT_ENOUGH_CASHABLE");
  let need = credits, amountToman = 0;
  for (const { lot, left } of lots) {
    if (need === 0) break;
    const take = Math.min(left, need);
    await tx.ledgerEntry.create({ data: { userId, lotId: lot.id, change: -take, reason: "cashout_hold", cashoutId } });
    amountToman += take * lot.tomanPerCredit;
    need -= take;
  }
  return { amountToman };
}

/** Gives held credits back. If their lot has expired meanwhile they expire at once, except refunded money: that gets GRACE_MS more. */
async function giveBack(tx: Tx, of: { cashoutId: string } | { quoteId: string }, held: LedgerReason, released: LedgerReason): Promise<void> {
  const find = () => tx.ledgerEntry.findMany({ where: { ...of, reason: held }, include: { lot: true } });
  const owner = (await find())[0]?.userId;
  if (owner) await lockUser(tx, owner);
  const now = new Date();
  for (const h of await find()) { // read again under the lock: the lot's expiry may have moved
    const expired = h.lot.expiresAt <= now;
    const grace = expired && h.lot.source === "refund";
    if (grace) {
      const [rest] = await remaining(tx, { id: h.lotId });
      if (rest) await tx.ledgerEntry.create({ data: { userId: h.userId, lotId: h.lotId, change: -rest.left, reason: "expire" } }); // what was never held is not extended
      await tx.creditLot.update({ where: { id: h.lotId }, data: { expiresAt: new Date(now.getTime() + GRACE_MS) } });
    }
    await tx.ledgerEntry.create({ data: { ...of, userId: h.userId, lotId: h.lotId, change: -h.change, reason: released } });
    if (expired && !grace) await tx.ledgerEntry.create({ data: { ...of, userId: h.userId, lotId: h.lotId, change: h.change, reason: "expire" } });
  }
}

export const releaseHold = (tx: Tx, cashoutId: string) => giveBack(tx, { cashoutId }, "cashout_hold", "cashout_release");

/** Daily: writes off what is left of every expired lot. Credits held by an open cash-out are not in the remainder, so they wait. */
export async function expireDue(now: Date): Promise<number> {
  const due = await prisma.$queryRaw<{ id: string; userId: string | null }[]>`
    SELECT l.id, l."userId" FROM credit_lot l JOIN ledger_entry e ON e."lotId" = l.id
    WHERE l."expiresAt" <= ${now} GROUP BY l.id HAVING SUM(e.change) > 0`; // lots already used up are never read again
  let n = 0;
  for (const lot of due) {
    await prisma.$transaction(async (tx) => {
      if (lot.userId) await lockUser(tx, lot.userId);
      const [again] = await remaining(tx, { id: lot.id, expiresAt: { lte: now } }); // a release may have extended it meanwhile
      if (!again) return;
      await tx.ledgerEntry.create({ data: { userId: lot.userId, lotId: lot.id, change: -again.left, reason: "expire" } });
      n++;
    });
  }
  return n;
}

/** Account deletion: everything the customer still holds is written off before their data goes. */
export async function writeOffAll(tx: Tx, userId: string, note: string): Promise<void> {
  await lockUser(tx, userId);
  for (const { lot, left } of await remaining(tx, { userId })) {
    await tx.ledgerEntry.create({ data: { userId, lotId: lot.id, change: -left, reason: "expire", note } });
  }
}

/** Holds `credits` of any unexpired credit for a job quote, oldest expiry first (design §6.2). The hold is the final debit if charged. */
export async function holdForQuote(tx: Tx, userId: string, credits: number, quoteId: string): Promise<{ tomanValue: number }> {
  if (credits === 0) return { tomanValue: 0 };
  await lockUser(tx, userId);
  const lots = await remaining(tx, { userId, expiresAt: { gt: new Date() } });
  if (lots.reduce((n, x) => n + x.left, 0) < credits) throw new ConflictException("NOT_ENOUGH_CREDITS");
  let need = credits, tomanValue = 0;
  for (const { lot, left } of lots) {
    if (need === 0) break;
    const take = Math.min(left, need);
    await tx.ledgerEntry.create({ data: { userId, lotId: lot.id, change: -take, reason: "job_hold", quoteId } });
    tomanValue += take * lot.tomanPerCredit;
    need -= take;
  }
  return { tomanValue };
}

export const releaseQuote = (tx: Tx, quoteId: string) => giveBack(tx, { quoteId }, "job_hold", "job_release");

/** Refunds a charged quote as new lots: bought or refunded credit comes back cashable at its price; free credit stays free. */
export async function refundQuote(tx: Tx, quoteId: string, actorId: string | null): Promise<void> {
  const holds = await tx.ledgerEntry.findMany({ where: { quoteId, reason: "job_hold" }, include: { lot: true } });
  const uncovered = holds[0]?.userId ? await uncoveredLots(tx, holds[0].userId) : new Map<string, string>();
  for (const h of holds) {
    if (!h.userId) continue; // the customer is gone; nobody to refund
    const paid = h.lot.source === "purchase" || h.lot.source === "refund" || h.lot.source === "plan"; // money was paid for these
    await addLot(tx, { userId: h.userId, source: paid ? "refund" : "goodwill", credits: -h.change, tomanPerCredit: paid ? h.lot.tomanPerCredit : 0, actorId: actorId ?? undefined, reason: "adjustment", quoteId: uncovered.get(h.lotId) ?? quoteId });
  }
}
