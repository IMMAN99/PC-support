import { randomUUID } from "node:crypto";
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, HttpCode, HttpException, Post, Req } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { customerEmail } from "./codes.js";
import { assertFreshSignIn } from "./fresh.js";
import { endResetLinks, realEmail, tellEmailRemoved, tellPasswordChanged } from "./number-change.js";
import { LOGIN, lockedNow, lockKey, recordFailure } from "./lockout.js";
import { hashPassword, verifyPassword } from "./password.js";
import { accountOf, add, parse } from "./proofs.js";

export const hasPassword = async (userId: string) => await prisma.account.count({ where: { userId, providerId: "credential", password: { not: null } } }) > 0;

/** «ورود و امنیت»: what the library's own routes (auth.ts) don't do. Closed to an SMS code alone for workers, like every route without @AnySignIn. */
@Controller("account")
export class SecurityController {
  private proofsOf = async (s: UserSession) => (await prisma.session.findUnique({ where: { id: s.session.id }, select: { proofs: true } }))?.proofs;
  /** Only right after the password was chosen or checked in the same request. A proof that nobody gave must never be written: the account can become a worker's later. */
  private async addPassword(s: UserSession) {
    await prisma.session.updateMany({ where: { id: s.session.id }, data: { proofs: add(await this.proofsOf(s), "password") } });
  }

  /** A first password, for somebody who signed in by SMS so far. Changing one asks for the old one: /api/auth/change-password. */
  @Post("password")
  @HttpCode(204)
  async setPassword(@Body() b: { password?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    assertFreshSignIn(s);
    const password = b?.password, userId = s.user.id;
    if (typeof password !== "string" || password.length < 12 || password.length > 128) throw new BadRequestException("PASSWORD_LENGTH");
    const hash = await hashPassword(password);
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR NO KEY UPDATE`;
      if (await tx.account.count({ where: { userId, providerId: "credential" } })) throw new ConflictException("PASSWORD_EXISTS");
      await tx.account.create({ data: { id: randomUUID(), accountId: userId, providerId: "credential", userId, password: hash } });
      await tx.session.deleteMany({ where: { userId, id: { not: s.session.id } } }); // as at every password change
    });
    await this.addPassword(s);
    await writeAudit({ action: "account.password_changed", actorId: userId, target: userId, ip: req.ip ?? null });
    await tellPasswordChanged(userId);
  }

  /** A customer's SMS second step. A worker always has one, so there is nothing to switch. Switching it on asks for both proofs: one that is lost would lock the person out. */
  @Post("sms-step")
  @HttpCode(204)
  async smsStep(@Body() b: { on?: unknown; password?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    assertFreshSignIn(s);
    const on = b?.on, userId = s.user.id, a = await accountOf(userId), role = (s.user as { role?: string | null }).role;
    if (typeof on !== "boolean") throw new BadRequestException("FIELD_INVALID:on");
    if (a?.owner) throw new ForbiddenException("OWNER_APP_ONLY");
    if (!a || role !== "customer") throw new ForbiddenException("WORKER_NEEDS_STEP");
    if (a.smsOn === on) return;
    if (on) {
      await this.checkPassword(userId, b.password, req.ip ?? null);
      if (!a.phone || !parse(await this.proofsOf(s)).includes("sms")) throw new ForbiddenException("SMS_FIRST");
      await this.addPassword(s);
    }
    await prisma.user.update({ where: { id: userId }, data: { smsSecondStep: on } });
    await writeAudit({ action: on ? "account.sms_step_on" : "account.sms_step_off", actorId: userId, target: userId, ip: req.ip ?? null });
  }

  /** A wrong one counts like one at sign-in, as on the library's own routes (auth.ts PASSWORD_PATHS). */
  private async checkPassword(userId: string, password: unknown, ip: string | null) {
    const kept = await prisma.account.findFirst({ where: { userId, providerId: "credential", password: { not: null } }, select: { password: true } });
    if (!kept) throw new ConflictException("PASSWORD_FIRST");
    const key = lockKey("login", userId);
    if (await lockedNow(LOGIN, key, ip)) throw new HttpException("ACCOUNT_LOCKED", 429);
    if (typeof password === "string" && password && password.length <= 128 && await verifyPassword({ hash: kept.password!, password })) return;
    if (typeof password === "string" && password) await recordFailure(LOGIN, key, ip);
    throw new BadRequestException("INVALID_PASSWORD");
  }

  @Delete("email")
  @HttpCode(204)
  async removeEmail(@Session() s: UserSession, @Req() req: Request) {
    assertFreshSignIn(s);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: s.user.id }, select: { id: true, role: true, email: true, phoneNumber: true } });
    if (u.role !== "customer") throw new ForbiddenException("WORK_EMAIL_STAYS");
    const from = realEmail(u.email);
    if (!from || !u.phoneNumber) throw new ConflictException("NO_EMAIL");
    // guarded on what was read: a number change at the same moment writes another placeholder
    const { count } = await prisma.user.updateMany({ where: { id: u.id, email: from, phoneNumber: u.phoneNumber }, data: { email: customerEmail(u.phoneNumber), emailVerified: false } });
    if (!count) throw new ConflictException("CHANGED_MEANWHILE");
    await endResetLinks(u.id);
    await writeAudit({ action: "account.email_removed", actorId: u.id, target: u.id, details: { from }, ip: req.ip ?? null });
    await tellEmailRemoved(from);
  }
}
