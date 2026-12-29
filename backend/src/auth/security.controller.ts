import { randomUUID } from "node:crypto";
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, HttpCode, Post, Req } from "@nestjs/common";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { customerEmail } from "./codes.js";
import { assertFreshSignIn } from "./fresh.js";
import { endResetLinks, realEmail, tellEmailRemoved, tellPasswordChanged } from "./number-change.js";
import { hashPassword } from "./password.js";
import { accountOf, add, type Proof } from "./proofs.js";

export const hasPassword = async (userId: string) => await prisma.account.count({ where: { userId, providerId: "credential", password: { not: null } } }) > 0;

/** «ورود و امنیت»: what the library's own routes (auth.ts) don't do. Closed to an SMS code alone for workers, like every route without @AnySignIn. */
@Controller("account")
export class SecurityController {
  /** The person set this up just now in this sign-in, so it counts for it: nobody is thrown out while making the account safer. */
  private async proven(s: UserSession, ...proofs: Proof[]) {
    const now = await prisma.session.findUnique({ where: { id: s.session.id }, select: { proofs: true } });
    await prisma.session.updateMany({ where: { id: s.session.id }, data: { proofs: add(now?.proofs, ...proofs) } });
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
      await tx.$queryRaw`SELECT id FROM "user" WHERE id = ${userId} FOR UPDATE`;
      if (await tx.account.count({ where: { userId, providerId: "credential" } })) throw new ConflictException("PASSWORD_EXISTS");
      await tx.account.create({ data: { id: randomUUID(), accountId: userId, providerId: "credential", userId, password: hash } });
      await tx.session.deleteMany({ where: { userId, id: { not: s.session.id } } }); // as at every password change
    });
    await this.proven(s, "password");
    await writeAudit({ action: "account.password_changed", actorId: userId, target: userId, ip: req.ip ?? null });
    await tellPasswordChanged(userId);
  }

  /** A customer's SMS second step. A worker always has one, so there is nothing to switch. */
  @Post("sms-step")
  @HttpCode(204)
  async smsStep(@Body() b: { on?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    assertFreshSignIn(s);
    const on = b?.on, userId = s.user.id, a = await accountOf(userId);
    if (typeof on !== "boolean") throw new BadRequestException("FIELD_INVALID:on");
    if (a?.owner) throw new ForbiddenException("OWNER_APP_ONLY");
    if (!a || a.worker) throw new ForbiddenException("WORKER_NEEDS_STEP");
    if (on && !await hasPassword(userId)) throw new ConflictException("PASSWORD_FIRST");
    if (on && !a.phone) throw new ConflictException("NUMBER_NOT_CONFIRMED");
    if (a.smsOn === on) return;
    await prisma.user.update({ where: { id: userId }, data: { smsSecondStep: on } });
    if (on) await this.proven(s, "password", "sms");
    await writeAudit({ action: on ? "account.sms_step_on" : "account.sms_step_off", actorId: userId, target: userId, ip: req.ip ?? null });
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
    if (!count) throw new ConflictException("STATUS_CHANGED");
    await endResetLinks(u.id);
    await writeAudit({ action: "account.email_removed", actorId: u.id, target: u.id, details: { from }, ip: req.ip ?? null });
    await tellEmailRemoved(from);
  }
}
