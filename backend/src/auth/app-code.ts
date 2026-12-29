import { createHmac, timingSafeEqual } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { config } from "../config.js";
import { prisma } from "../prisma.js";

type Key = Parameters<typeof symmetricDecrypt>[0]["key"];

/** The authenticator app's code for one 30-second step (RFC 6238, as the library makes it). */
function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", secret).update(counter).digest(), at = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Marks an app code as used; false when it was used before. The last five: a code lives three 30-second steps, and no more than five different ones work in that time. */
export async function spendAppCode(userId: string, code: string): Promise<boolean> {
  const used = createHmac("sha256", config.authSecret).update(`skip:${userId}:${code}`).digest("hex");
  return await prisma.$executeRaw`UPDATE "user" SET "ownerSkipCode" = left(concat_ws(' ', ${used}::text, "ownerSkipCode"), 324) WHERE id = ${userId} AND position(${used}::text in coalesce("ownerSkipCode", '')) = 0` === 1;
}

/** A code of the person's app, one step early or late at most, and each only once. */
export async function useAppCode(userId: string, code: string, key: Key): Promise<boolean> {
  const row = await prisma.twoFactor.findFirst({ where: { userId, NOT: { verified: false } }, select: { secret: true } });
  if (!row || !/^\d{6}$/.test(code)) return false;
  const secret = await symmetricDecrypt({ key, data: row.secret }), now = Math.floor(Date.now() / 30_000);
  const right = [now - 1, now, now + 1].filter((s) => timingSafeEqual(Buffer.from(codeAt(secret, s)), Buffer.from(code))).length > 0;
  return right && spendAppCode(userId, code);
}

/** One of the backup codes; it is gone afterwards. */
export async function useBackupCode(userId: string, code: string, key: Key): Promise<boolean> {
  const row = await prisma.twoFactor.findFirst({ where: { userId, NOT: { verified: false } }, select: { id: true, backupCodes: true } });
  if (!row) return false;
  const codes = JSON.parse(await symmetricDecrypt({ key, data: row.backupCodes })) as string[];
  if (!codes.includes(code)) return false;
  const backupCodes = await symmetricEncrypt({ key, data: JSON.stringify(codes.filter((c) => c !== code)) });
  return (await prisma.twoFactor.updateMany({ where: { id: row.id, backupCodes: row.backupCodes }, data: { backupCodes } })).count === 1;
}
