import { BadRequestException, Body, ConflictException, Controller, HttpCode, HttpException, HttpStatus, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { AllowAnonymous } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { auth } from "../auth/auth.js";
import { isValidUsername, normalizeUsername } from "../auth/username.js";
import { config } from "../config.js";
import { writeAudit } from "../audit/audit.js";
import { POLICIES } from "../declarations/policies.js";
import { prisma } from "../prisma.js";
import { RequireHumanCheckGuard } from "../human-check/require-human-check.guard.js";

interface SignUpBody { name?: unknown; email?: unknown; username?: unknown; password?: unknown; acceptTerms?: unknown; acceptPrivacy?: unknown }

@Controller("technicians")
export class SignUpController {
  /** Technician self sign-up (A-08). Creates an applicant account only; it grants no access to customers. */
  @Post("sign-up")
  @UseGuards(RequireHumanCheckGuard)
  @HttpCode(201)
  @AllowAnonymous()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async signUp(@Body() body: SignUpBody, @Req() req: Request) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (name.length < 3 || name.length > 100) throw new BadRequestException("INVALID_NAME");
    // @customer.invalid is the placeholder of SMS-code customer accounts (auth.ts).
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith("@customer.invalid")) throw new BadRequestException("INVALID_EMAIL");
    if (!isValidUsername(normalizeUsername(username))) throw new BadRequestException("INVALID_USERNAME");
    if (password.length < 12 || password.length > 128) throw new BadRequestException("PASSWORD_LENGTH");
    if (body.acceptTerms !== true || body.acceptPrivacy !== true) throw new BadRequestException("POLICIES_NOT_ACCEPTED");

    if (config.authRateLimit) {
      const since = new Date(Date.now() - 86_400_000);
      const [fromIp, all] = await Promise.all([
        req.ip ? prisma.auditLog.count({ where: { action: "technician.signed_up", ip: req.ip, createdAt: { gte: since } } }) : 0,
        prisma.auditLog.count({ where: { action: "technician.signed_up", createdAt: { gte: since } } }),
      ]);
      if (fromIp >= config.technicianSignUpsPerIpPerDay || all >= config.technicianSignUpsPerDayGlobal) throw new HttpException("TOO_MANY_ATTEMPTS", HttpStatus.TOO_MANY_REQUESTS);
    }

    let userId: string;
    try {
      // the email link verifies on the API, then sends the browser back to the portal
      const res = await auth.api.signUpEmail({ body: { name, email, username, password, callbackURL: `${config.portalUrl}/verify` } });
      userId = res.user.id;
    } catch (e) {
      const code = (e as { body?: { code?: string } }).body?.code ?? "";
      if (code === "USERNAME_IS_ALREADY_TAKEN") throw new BadRequestException(code);
      if (/EXIST/i.test(code)) throw new ConflictException("EMAIL_IN_USE");
      throw e;
    }
    try {
      await prisma.$transaction([
        prisma.technicianApplication.create({ data: { userId } }),
        prisma.declarationAcceptance.createMany({ data: [
          { userId, key: "terms", version: POLICIES.terms.version },
          { userId, key: "privacy", version: POLICIES.privacy.version },
        ], skipDuplicates: true }),
      ]);
    } catch (e) {
      // No half-made account: otherwise the email stays taken with no application behind it (audit C-07).
      await prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
      throw e;
    }
    await writeAudit({ action: "technician.signed_up", actorId: userId, target: userId, ip: req.ip ?? null });
    return { ok: true };
  }
}
