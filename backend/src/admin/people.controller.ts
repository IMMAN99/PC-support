import { randomBytes } from "node:crypto";
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Req } from "@nestjs/common";
import { assertCan, Can } from "../policy/can.decorator.js";
import { skipOf } from "../policy/skip.js";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { writeAudit } from "../audit/audit.js";
import { auth } from "../auth/auth.js";
import { accountOf } from "../auth/proofs.js";
import { assertFreshSignIn } from "../auth/fresh.js";
import { changeNumberAtDesk, textDeskCode } from "../auth/desk-number.js";
import { giveRecoveryCode } from "../auth/recovery-code.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { shownName } from "../credits/sheba.js";
import { releaseHeldWork } from "../applications/transitions.js";
import { byName, clean } from "../auth/sign-in-try.js";
import { MOBILE_RE } from "../auth/codes.js";
import { becomeStaff, leaveStaff } from "./staff-account.js";
import { createStaff } from "../cli/create-admin.js";
import { Prisma } from "../generated/prisma/client.js";
import { searchPage } from "../search/engine.js";
import { orderedByIds, runSearch } from "../search/run.js";

type AdminReq = Request & { session: { user: { id: string }; session: { createdAt: Date | string } } };

@Controller("admin")
@AdminOnly()
export class AdminPeopleController {
  /** Senior level (A-26): only for approved technicians; every change is audited. */
  @Post("technicians/:userId/senior")
  @OpenInside()
  @Can("technicians.senior_set")
  @HttpCode(204)
  async senior(@Param("userId") userId: string, @Body() body: { isSenior?: unknown; reason?: unknown }, @Req() req: AdminReq) {
    if (typeof body.isSenior !== "boolean") throw new BadRequestException("INVALID_VALUE");
    const app = await prisma.technicianApplication.findUnique({ where: { userId } });
    if (!app) throw new NotFoundException();
    if (body.isSenior && app.status !== "approved") throw new ConflictException("NOT_APPROVED");
    await prisma.user.update({ where: { id: userId }, data: { isSenior: body.isSenior } });
    await writeAudit({ action: body.isSenior ? "technician.senior_set" : "technician.senior_removed", actorId: req.session.user.id,
      target: userId, details: typeof body.reason === "string" && body.reason ? { reason: body.reason.slice(0, 500) } : {} });
  }

  /**
   * S-3 person picker (spec Part S §13): any user may be looked up (technician, customer, admin). Only id, name, role and
   * username leave; never email or mobile. One page of 20, no cursor. No `q` is an empty list, not everybody.
   */
  @Post("people/search")
  @OpenInside()
  @Can("people.search")
  @HttpCode(200)
  search(@Body() body: unknown) {
    // Only q is read: the picker has no cursor, so a stray one in the body is ignored, not validated.
    return runSearch("people", { q: (body as { q?: unknown } | null)?.q }, async ({ words }) => {
      // The picker never shows a number, so it must not confirm one bit by bit either: digits count only as a whole mobile number.
      if (words?.some((w) => /^[0-9]+$/.test(w) && !/^0?9[0-9]{9}$/.test(w))) return { mode: "exact", results: 0, response: [] };
      const page = await searchPage(
        { from: Prisma.sql`"user" u`, text: Prisma.sql`u."searchText"`, createdAt: Prisma.sql`u."createdAt"`, id: Prisma.sql`u.id`, where: [], exactDigits: true },
        words, null, 20, {});
      const rows = await prisma.user.findMany({ where: { id: { in: page.ids } }, select: { id: true, name: true, role: true, username: true, phoneNumber: true } });
      const items = orderedByIds(page.ids, rows).map(({ phoneNumber, ...u }) => ({ ...u, name: shownName({ name: u.name, phoneNumber }) }));
      return { mode: page.mode, results: items.length, response: items };
    }, { emptyWhenNoQuery: [] });
  }

  /** Who may help this person at the desk, and the reason for it. Customers have the SMS code, and the office for the rest. */
  private async atDesk(userId: string, body: { reason?: unknown }, req: AdminReq): Promise<string> {
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 3 || reason.length > 500) throw new BadRequestException("REASON_REQUIRED");
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { isOwner: true, banned: true } }), a = await accountOf(userId);
    if (!target || !a || target.banned) throw new NotFoundException();
    await assertCan(req.session.user.id, "accounts.recover", { targetUserId: userId, targetOwner: target.isOwner, touchesAdmin: !!await prisma.staffRoleGrant.count({ where: { userId, role: "md" } }) }, skipOf(req), userId);
    if (!a.worker) throw new ConflictException("NOT_A_WORKER");
    return reason;
  }

  /** A one-time code for a worker who stands at the desk and has lost every way to a new password (login design §5). */
  @Post("people/:userId/recover")
  @Can("accounts.recover")
  @HttpCode(201)
  async recover(@Param("userId") userId: string, @Body() body: { reason?: unknown }, @Req() req: AdminReq) {
    const reason = await this.atDesk(userId, body, req);
    assertFreshSignIn(req.session); // a computer left open must not hand out somebody's account
    return { code: await giveRecoveryCode(userId, req.session.user.id, reason) };
  }

  /** A worker at the desk whose old phone is gone: texts a code to the new number (number-change.ts). */
  @Post("people/:userId/number")
  @Can("accounts.recover")
  @HttpCode(204)
  async askNumber(@Param("userId") userId: string, @Body() body: { reason?: unknown; phone?: unknown }, @Req() req: AdminReq) {
    await this.atDesk(userId, body, req);
    assertFreshSignIn(req.session);
    await textDeskCode(req.session.user.id, userId, body.phone, req.ip ?? null);
  }

  /** The code they read out saves the number. */
  @Post("people/:userId/number/confirm")
  @Can("accounts.recover")
  @HttpCode(204)
  async confirmNumber(@Param("userId") userId: string, @Body() body: { reason?: unknown; phone?: unknown; code?: unknown }, @Req() req: AdminReq) {
    await changeNumberAtDesk(req.session.user.id, userId, body.phone, body.code, await this.atDesk(userId, body, req), req.ip ?? null);
  }

  @Get("admins")
  @Can("staff.manage_admins")
  async admins() {
    const rows = await prisma.user.findMany({ where: { role: "admin" }, orderBy: { createdAt: "asc" },
      select: { id: true, name: true, email: true, twoFactorEnabled: true, banned: true, createdAt: true, phoneNumber: true, phoneNumberVerified: true, isOwner: true, staffRoles: { where: { role: "md" }, select: { id: true } } } });
    return rows.map(({ phoneNumber, phoneNumberVerified, staffRoles, ...u }) => ({ ...u, isAdmin: staffRoles.length > 0, phoneConfirmed: !!phoneNumber && !!phoneNumberVerified })); // the number itself stays here
  }

  /** A-15: adds a staff account without any access. Somebody who is already a customer keeps their account (staff-account.ts); a new person sets
   *  their own password by email and must confirm their number or set up the app before staff pages open. */
  @Post("admins")
  @Can("staff.manage_admins")
  @HttpCode(201)
  async addAdmin(@Body() body: { email?: unknown; phone?: unknown; name?: unknown }, @Req() req: AdminReq) {
    const typed = body.phone ?? body.email, who = clean(typed), byPhone = body.phone !== undefined;
    // `clean` cuts what is too long: a link must not go to the shorter address
    if (typeof typed !== "string" || typed.trim().length > 254 || (byPhone ? !MOBILE_RE.test(who) : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(who) || who.endsWith("@customer.invalid"))) throw new BadRequestException("INVALID_INPUT");
    const known = await prisma.user.findFirst({ where: byName(who), select: { id: true } });
    if (known) return becomeStaff(known.id, req.session.user.id);
    if (byPhone) throw new NotFoundException("NO_SUCH_NUMBER");
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length < 3 || name.length > 100) throw new BadRequestException("NAME_NEEDED");
    // Nobody knows this password: the new person sets their own through the emailed link (or later through «forgot password»).
    const id = await createStaff(who, name, randomBytes(32).toString("base64url"), req.session.user.id).catch((e: { body?: { code?: string } }) => {
      throw e.body?.code === "INVALID_EMAIL" ? new BadRequestException("INVALID_INPUT") : e; // the library is stricter than the line above
    });
    await auth.api.requestPasswordReset({ body: { email: who, redirectTo: `${config.portalUrl}/reset` } });
    return { id, name, existing: false };
  }

  /** Removing staff rights ends every sign-in; the person stays as a customer (leaveStaff). Only an owner removes an admin, and the last active account can't be removed. */
  @Delete("admins/:userId")
  @Can("staff.manage_admins")
  @HttpCode(204)
  async removeAdmin(@Param("userId") userId: string, @Req() req: AdminReq) {
    const target = await prisma.user.findUnique({ where: { id: userId } });
    if (!target || target.role !== "admin" || target.banned) throw new NotFoundException();
    const isMd = async (db: Pick<typeof prisma, "staffRoleGrant">) => !!await db.staffRoleGrant.count({ where: { userId, role: "md" } }), touchesAdmin = await isMd(prisma);
    await assertCan(req.session.user.id, "staff.manage_admins", { targetOwner: target.isOwner, touchesAdmin }, skipOf(req), userId);
    await prisma.$transaction(async (tx) => {
      // One removal at a time, so two admins removing each other cannot both pass the count (audit C-09).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin_removal'))`;
      const active = await tx.user.count({ where: { role: "admin", OR: [{ banned: false }, { banned: null }] } });
      if (active <= 1) throw new ConflictException("LAST_ADMIN");
      // Nor the last admin: nobody else could give jobs or change settings (policy engine). Same lock as access changes.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff_roles'))`;
      if (await isMd(tx) !== touchesAdmin) throw new ConflictException("CHANGED_MEANWHILE"); // made or unmade «مدیر کل» since the rules were asked
      const otherMds = await tx.staffRoleGrant.count({ where: { role: "md", userId: { not: userId }, user: { role: "admin", OR: [{ banned: false }, { banned: null }] } } });
      if (otherMds === 0 && await tx.staffRoleGrant.count({ where: { role: "md", userId } })) throw new ConflictException("LAST_MD");
      if (!await leaveStaff(tx, userId)) throw new NotFoundException();
      await releaseHeldWork(tx, userId, req.session.user.id, "removed", "admin"); // returns held requests to the queue, ends sessions
    });
    await writeAudit({ action: "admin.removed", actorId: req.session.user.id, target: userId });
  }
}
