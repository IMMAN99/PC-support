import { randomInt } from "node:crypto";
import { prisma } from "../prisma.js";
import { codeKey } from "./codes.js";

const LIFE_MS = 15 * 60_000;
const keyOf = (userId: string, code: string) => codeKey(`recovery:${userId}`, code);

/** A code for somebody who has lost every way to a new password (login design §5): 8 digits, 15 minutes, once. A newer one ends the older. */
export async function giveRecoveryCode(userId: string, by: string, reason: string): Promise<string> {
  const code = String(randomInt(100_000_000)).padStart(8, "0");
  await prisma.$transaction([prisma.accountRecovery.deleteMany({ where: { userId } }),
    prisma.accountRecovery.create({ data: { userId, codeHash: keyOf(userId, code), byId: by, reason, expiresAt: new Date(Date.now() + LIFE_MS) } }),
    prisma.auditLog.create({ data: { action: "account.recovery_code", actorId: by === "cli" ? null : by, target: userId, details: by === "cli" ? { reason, via: "cli" } : { reason } } })]);
  return code;
}
export const useRecoveryCode = async (userId: string, code: string): Promise<boolean> =>
  (await prisma.accountRecovery.updateMany({ where: { userId, codeHash: keyOf(userId, code), usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } })).count === 1;
