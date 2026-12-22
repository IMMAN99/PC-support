import { ConflictException } from "@nestjs/common";
import type { WalletReason } from "../generated/prisma/client.js";
import { readSettings } from "../policy/load.js";
import type { Tx } from "../jobs/jobs.js";
import { prisma } from "../prisma.js";

/** Technician wallet (claude/Poshtiban_PC_Technician_Pay_Design.md §8–9): Toman, + to the technician, − owed or paid out. */

/** Serializes every wallet write for one technician (held to the end of the transaction). */
export async function lockWallet(tx: Tx, technicianId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wallet:${technicianId}`}))`;
}

/** Available = every line except waiting earnings; an earning waits until availableAt and while its quote has an open dispute.
 *  A reversed earning is settled at once (its reversal already counts), so an approved dispute leaves no false debt. */
export async function walletOf(db: Tx | typeof prisma, technicianId: string, now = new Date()): Promise<{ available: number; waiting: number; total: number }> {
  const [r] = await db.$queryRaw<{ total: bigint | null; waiting: bigint | null }[]>`
    SELECT SUM(w.change) AS total,
           SUM(w.change) FILTER (WHERE w.reason = 'job_earning' AND (w."availableAt" > ${now}
             OR EXISTS (SELECT 1 FROM dispute d WHERE d."quoteId" = w."quoteId" AND d.status = 'open'))
             AND NOT EXISTS (SELECT 1 FROM tech_wallet_entry r WHERE r."quoteId" = w."quoteId" AND r.reason = 'earning_reversal')) AS waiting
    FROM tech_wallet_entry w WHERE w."technicianId" = ${technicianId}`;
  const total = Number(r?.total ?? 0), waiting = Number(r?.waiting ?? 0);
  return { available: total - waiting, waiting, total };
}

export async function addWalletLine(tx: Tx, l: { technicianId: string; change: number; reason: WalletReason; quoteId?: string; payoutId?: string;
  availableAt?: Date; bankRef?: string; actorId?: string; note?: string | null }): Promise<void> {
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
