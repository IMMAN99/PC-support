import { createHash } from "node:crypto";
import { config } from "../config.js";
import { prisma } from "../prisma.js";

/** Lockouts (audit F-02, F-26), kept in audit rows (no schema change). Per kind: `failed` per wrong try, `ok` after a
 *  right one, `locked` when one address hits the limit and `lockedAny` when all addresses together hit the account-wide
 *  limit. The lock lasts `accountLockMinutes`; for one address it doubles with every further lock in 24 hours (the
 *  account-wide one doesn't, so an attacker with many addresses can't keep the owner out for a day). A success, or an operator's `auth.account_unlocked` row, ends the count:
 *  failures before it are ignored. The key is the account id, or for an unknown name a hash of it, so a lock never
 *  shows whether the account exists. */
export type LockKind = { name: string; failed: string; ok: string; locked: string; lockedAny: string; max: () => number; maxAny: () => number };
export const LOGIN: LockKind = { name: "sign-in", failed: "auth.sign_in_failed", ok: "auth.sign_in_ok", locked: "auth.account_locked", lockedAny: "auth.account_locked_any_ip",
  max: () => config.accountLockFailures, maxAny: () => config.accountLockFailuresAnyIp };
export const SECOND_STEP: LockKind = { name: "second-step", failed: "auth.second_step_failed", ok: "auth.second_step_ok", locked: "auth.second_step_locked", lockedAny: "auth.second_step_locked_any_ip",
  max: () => config.secondStepLockFailures, maxAny: () => config.secondStepLockFailuresAnyIp };
export const UNLOCKED = "auth.account_unlocked";

export const lockKey = (kind: string, id: string) => createHash("sha256").update(`${config.authSecret}${kind}:${id}`).digest("hex");

/** Where counting restarts: the window start, or later the last success or unlock of this account. */
async function countFrom(db: Pick<typeof prisma, "auditLog">, kind: LockKind, key: string, minutes = config.accountLockMinutes): Promise<Date> {
  const since = new Date(Date.now() - minutes * 60_000);
  const reset = await db.auditLog.findFirst({ where: { action: { in: [kind.ok, UNLOCKED] }, target: key, createdAt: { gt: since } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  return reset?.createdAt ?? since;
}

const DAY_MIN = 1440;
export async function lockedNow(kind: LockKind, key: string, ip: string | null): Promise<boolean> {
  if (await prisma.auditLog.findFirst({ where: { target: key, action: kind.lockedAny, createdAt: { gt: await countFrom(prisma, kind, key) } }, select: { id: true } })) return true;
  const locks = await prisma.auditLog.findMany({ where: { target: key, action: kind.locked, ip, createdAt: { gt: await countFrom(prisma, kind, key, DAY_MIN) } },
    orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  return locks.length > 0 && Date.now() < locks[0].createdAt.getTime() + Math.min(config.accountLockMinutes * 2 ** (locks.length - 1), DAY_MIN) * 60_000;
}

/** Wrong sign-in tries of one account from one address since its last success, unlock or the window start (drives the human-check step-up). */
export async function failureCount(accountKey: string, ip: string): Promise<number> {
  return prisma.auditLog.count({ where: { action: LOGIN.failed, target: accountKey, ip, createdAt: { gt: await countFrom(prisma, LOGIN, accountKey) } } });
}

export async function recordSuccess(kind: LockKind, key: string, ip: string | null): Promise<void> {
  await prisma.auditLog.create({ data: { action: kind.ok, target: key, ip } });
}

/** One wrong try. The check and the writes run under a per-account advisory lock, so parallel tries are counted one
 *  after the other and write each lock once. shortcut: tries already past the password check when the limit is hit
 *  still count (and lock); nothing holds new tries back until their own answer is known, fine while the hash is slow. */
export async function recordFailure(kind: LockKind, key: string, ip: string | null): Promise<void> {
  const locks = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    await tx.auditLog.create({ data: { action: kind.failed, target: key, ip } });
    const floor = await countFrom(tx, kind, key);
    // Failures before the last lock of the same scope are spent: after a lock ends, the same number of new wrong tries lock again.
    const after = async (action: string, where: object) => (await tx.auditLog.findFirst({ where: { action, target: key, createdAt: { gt: floor }, ...where }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }))?.createdAt ?? floor;
    const fromIp = await after(kind.locked, { ip });
    const fromAny = await after(kind.lockedAny, {});
    const written: string[] = [];
    if (await tx.auditLog.count({ where: { action: kind.failed, target: key, ip, createdAt: { gt: fromIp } } }) >= kind.max()) {
      await tx.auditLog.create({ data: { action: kind.locked, target: key, ip } });
      written.push("one address");
    }
    if (await tx.auditLog.count({ where: { action: kind.failed, target: key, createdAt: { gt: fromAny } } }) >= kind.maxAny()) {
      await tx.auditLog.create({ data: { action: kind.lockedAny, target: key, ip } });
      written.push("all addresses");
    }
    return written;
  });
  // No account, address or name in the alert; the audit row has the key.
  for (const scope of locks) console.error(`ALERT: account locked (${kind.name}, ${scope})`);
}

/** Operator unlock (CLI): failures before this row are ignored for the account's sign-in, second step and forgotten password. */
export async function unlockAccount(userId: string): Promise<void> {
  for (const kind of ["login", "second", "reset", "person"]) {
    await prisma.auditLog.create({ data: { action: UNLOCKED, target: lockKey(kind, userId), details: { by: "cli" } } });
  }
}
