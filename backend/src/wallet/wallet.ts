import { ConflictException, ForbiddenException } from "@nestjs/common";
import { insideNow } from "../auth/acting.js";
import { Prisma, type WalletReason } from "../generated/prisma/client.js";
import { readSettings } from "../policy/load.js";
import type { Tx } from "../jobs/jobs.js";
import { prisma } from "../prisma.js";

/** Technician wallet (claude/Poshtiban_PC_Technician_Pay_Design.md §8–9): Toman, + to the technician, − owed or paid out. */

/** Serializes every wallet write for one technician (held to the end of the transaction). */
export async function lockWallet(tx: Tx, technicianId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wallet:${technicianId}`}))`;
}

/** Was the job of wallet line `w` paid with refunded credit from one of the jobs in `open`? */
const paidWith = (open: string[]) => Prisma.sql`EXISTS (SELECT 1 FROM ledger_entry h JOIN ledger_entry a ON a."lotId" = h."lotId" AND a.reason = 'adjustment' AND a."quoteId" = ANY(${open})
             WHERE h."quoteId" = w."quoteId" AND h.reason = 'job_hold')`;

/** Is wallet line `w` an earning that still waits: before availableAt, during an open dispute, or paid with refunded credit whose
 *  first technician hasn't covered it (`open`, from uncoveredQuotes). A reversed earning no longer waits. */
const waits = (open: string[], now: Date) => Prisma.sql`(w.reason = 'job_earning' AND (COALESCE(w."availableAt" > ${now}, false)
  OR EXISTS (SELECT 1 FROM dispute d WHERE d."quoteId" = w."quoteId" AND d.status = 'open')
  OR ${paidWith(open)})
  AND NOT EXISTS (SELECT 1 FROM tech_wallet_entry r WHERE r."quoteId" = w."quoteId" AND r.reason = 'earning_reversal'))`;

/**
 * Of the given jobs, those paid straight to their technician and refunded as credit, whose technician has not covered the refund yet.
 * Covered = after the dispute the technician's wallet reached zero or more at least once, so their later debts don't count. Earnings that
 * are still waiting, disputed or taken back before they were free don't cover anything; one taken back later did cover, and what it freed
 * stays free. Nor do earnings paid with someone else's uncovered refund cover, so all such jobs are settled together, round by round,
 * until no more of them turns out to be covered.
 */
export async function uncoveredQuotes(db: Tx | typeof prisma, quoteIds: string[], now = new Date()): Promise<string[]> {
  if (!quoteIds.length) return [];
  const wanted = await db.quote.count({ where: { id: { in: quoteIds }, payMethod: "direct", technicianId: { not: null } } });
  if (!wanted) return []; // the usual case: nothing to work out
  let open = (await db.quote.findMany({ where: { payMethod: "direct", technicianId: { not: null }, dispute: { status: "approved" } }, select: { id: true } })).map((q) => q.id);
  open = [...new Set([...open, ...quoteIds])];
  for (;;) {
    const still = (await db.$queryRaw<{ id: string }[]>`
      SELECT q.id FROM quote q WHERE q.id = ANY(${open}) AND q."payMethod" = 'direct' AND q."technicianId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT w."createdAt", SUM(w.change) OVER (ORDER BY w."createdAt", w.id) AS total
          FROM tech_wallet_entry w WHERE w."technicianId" = q."technicianId" AND NOT ${waits(open, now)}
            AND NOT (w.reason IN ('job_earning', 'earning_reversal') AND EXISTS (
              SELECT 1 FROM tech_wallet_entry r JOIN tech_wallet_entry e ON e."quoteId" = r."quoteId" AND e.reason = 'job_earning'
              WHERE r."quoteId" = w."quoteId" AND r.reason = 'earning_reversal'
                AND (r."createdAt" < e."availableAt" OR EXISTS (SELECT 1 FROM dispute d WHERE d."quoteId" = w."quoteId") OR ${paidWith(open)})))) s
        WHERE s.total >= 0 AND s."createdAt" >= (SELECT MAX(d."createdAt") FROM tech_wallet_entry d WHERE d."quoteId" = q.id))`).map((q) => q.id);
    if (still.length === open.length) return still.filter((id) => quoteIds.includes(id));
    open = still;
  }
}

/** The technician's jobs that were paid with refunded credit nobody has covered yet, each with the refunded job behind it. */
export async function owedBehind(db: Tx | typeof prisma, technicianId: string, now = new Date()): Promise<{ quoteId: string; behind: string }[]> {
  const rows = await db.$queryRaw<{ quoteId: string; behind: string }[]>`
    SELECT DISTINCT w."quoteId", a."quoteId" AS behind FROM tech_wallet_entry w
    JOIN ledger_entry h ON h."quoteId" = w."quoteId" AND h.reason = 'job_hold'
    JOIN ledger_entry a ON a."lotId" = h."lotId" AND a.reason = 'adjustment' AND a."quoteId" IS NOT NULL
    WHERE w."technicianId" = ${technicianId} AND w.reason = 'job_earning'`;
  const open = new Set(await uncoveredQuotes(db, rows.map((r) => r.behind), now));
  return rows.filter((r) => open.has(r.behind));
}

/** Available = every line except waiting earnings; an earning waits until availableAt, while its quote has an open dispute, and while it was paid with uncovered credit.
 *  A reversed earning is settled at once (its reversal already counts), so an approved dispute leaves no false debt. */
export async function walletOf(db: Tx | typeof prisma, technicianId: string, now = new Date()): Promise<{ available: number; waiting: number; total: number }> {
  const open = (await owedBehind(db, technicianId, now)).map((r) => r.behind);
  const [r] = await db.$queryRaw<{ total: bigint | null; waiting: bigint | null }[]>`
    SELECT SUM(w.change) AS total,
           SUM(w.change) FILTER (WHERE ${waits(open, now)}) AS waiting
    FROM tech_wallet_entry w WHERE w."technicianId" = ${technicianId}`;
  const total = Number(r?.total ?? 0), waiting = Number(r?.waiting ?? 0);
  return { available: total - waiting, waiting, total };
}

/** Money from work still between the company and this person: a wallet that isn't at zero, or a payout on its way. Without the account nobody would know whose it is. */
export async function workMoneyOpen(db: Tx | typeof prisma, userId: string): Promise<boolean> {
  if (!await db.techWalletEntry.findFirst({ where: { technicianId: userId }, select: { id: true } })) return false; // nearly everybody: asked with every request (auth/proofs.ts)
  return !!await db.techPayout.count({ where: { technicianId: userId, status: { in: ["requested", "prepared", "approved"] } } }) || (await walletOf(db, userId)).total !== 0;
}

export async function addWalletLine(tx: Tx, l: { technicianId: string; change: number; reason: WalletReason; quoteId?: string; payoutId?: string;
  availableAt?: Date; bankRef?: string; actorId?: string; note?: string | null }): Promise<void> {
  // an owner inside another account pays nobody (auth/inside.ts); taking an earning back goes with a cancelled request
  if (insideNow() && l.reason !== "earning_reversal") throw new ForbiddenException("INSIDE_CLOSED");
  await tx.techWalletEntry.create({ data: l });
}

/** A technician owing more than pay.debt_limit_toman takes no new job (pay design §9 rule 7). */
export async function overDebtLimit(db: Tx | typeof prisma, technicianId: string): Promise<boolean> {
  const limit = (await readSettings(db))["pay.debt_limit_toman"] as number;
  return (await walletOf(db, technicianId)).available < -limit;
}

export async function assertUnderDebtLimit(db: Tx | typeof prisma, technicianId: string): Promise<void> {
  if (await overDebtLimit(db, technicianId)) throw new ConflictException("DEBT_LIMIT");
}

/** For a request move's `before` hook: checks the limit under the wallet lock, inside the move's transaction. */
export async function debtLimitInTx(tx: Tx, technicianId: string): Promise<void> {
  await lockWallet(tx, technicianId);
  await assertUnderDebtLimit(tx, technicianId);
}
