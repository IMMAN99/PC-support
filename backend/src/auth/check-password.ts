import { BadRequestException, ConflictException, HttpException } from "@nestjs/common";
import { prisma } from "../prisma.js";
import { LOGIN, lockedNow, lockKey, recordFailure } from "./lockout.js";
import { verifyPassword } from "./password.js";

/** Asks a signed-in person for the password again. A wrong one counts like one at sign-in, as on the library's own routes (auth.ts PASSWORD_PATHS). */
export async function checkPassword(userId: string, password: unknown, ip: string | null): Promise<void> {
  const kept = await prisma.account.findFirst({ where: { userId, providerId: "credential", password: { not: null } }, select: { password: true } });
  if (!kept) throw new ConflictException("PASSWORD_FIRST");
  const key = lockKey("login", userId);
  if (await lockedNow(LOGIN, key, ip)) throw new HttpException("ACCOUNT_LOCKED", 429);
  if (typeof password === "string" && password && password.length <= 128 && await verifyPassword({ hash: kept.password!, password })) return;
  if (typeof password === "string" && password) await recordFailure(LOGIN, key, ip);
  throw new BadRequestException("INVALID_PASSWORD");
}
