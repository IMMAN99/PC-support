import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Put,
  Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { bookedIn, setClosedDays } from "../reservations/closing.js";
import { Can } from "./can.decorator.js";
import { decide, STAFF_ROLES, type StaffRole } from "./engine.js";
import { loadEnv, loadPerson, readSettings, setSetting, SETTING_KEYS, type SettingKey } from "./load.js";
import { ACTIONS, hasForbiddenPair, RULES } from "./rules.js";
import { settle, skipOf } from "./skip.js";

type AdminReq = Request & { session: { user: { id: string } } };
const isRole = (r: unknown): r is StaffRole => typeof r === "string" && (STAFF_ROLES as readonly string[]).includes(r);

@Controller("admin")
@AdminOnly()
export class StaffController {
  @Get("staff")
  @Can("staff.grant_role")
  async list() {
    const users = await prisma.user.findMany({ where: { role: "admin", OR: [{ banned: false }, { banned: null }] }, orderBy: { createdAt: "asc" },
      select: { id: true, name: true, isOwner: true, staffRoles: { select: { role: true } } } });
    return users.map((u) => ({ userId: u.id, name: u.name, isOwner: u.isOwner, roles: u.staffRoles.map((g) => g.role).filter(isRole).sort() }));
  }

  /** Replaces one staff member's roles. Every added role is asked of the policy engine with the final role set as the record. */
  @Put("staff/:userId/roles")
  @Can("staff.grant_role")
  @HttpCode(204)
  async setRoles(@Param("userId") userId: string, @Body() body: { roles?: unknown; reason?: unknown }, @Req() req: AdminReq) {
    if (!Array.isArray(body.roles) || !body.roles.every(isRole)) throw new BadRequestException("INVALID_ROLE");
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    if (reason.length < 3) throw new BadRequestException("REASON_REQUIRED"); // the portal says «حداقل ۳ حرف»
    const wanted = [...new Set(body.roles as StaffRole[])];
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, banned: true, isOwner: true } });
    if (!target || target.role !== "admin" || target.banned) throw new NotFoundException();

    const actorId = req.session.user.id;
    const [person, env] = await Promise.all([loadPerson(actorId), loadEnv()]);
    const current = (await prisma.staffRoleGrant.findMany({ where: { userId, cityId: null }, select: { role: true } })).map((g) => g.role);
    const added = wanted.filter((r) => !current.includes(r));
    const removed = current.filter((r) => !(wanted as string[]).includes(r));
    // The first check (no role) catches a change to one's own roles even when it only removes.
    await settle(prisma, { person, env, action: "staff.grant_role", reason, skip: skipOf(req), target: userId, records: ["", ...added].map((role) =>
      ({ targetUserId: userId, role, targetRoles: wanted, touchesAdmin: [...added, ...removed].includes("md"), targetOwner: target.isOwner })) });
    if (!added.length && !removed.length) return;

    await prisma.$transaction(async (tx) => {
      // One role change at a time, so two MDs removing each other cannot leave the company without one (as admin removal, C-09).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff_roles'))`;
      await tx.staffRoleGrant.deleteMany({ where: { userId, cityId: null, role: { in: removed } } });
      await tx.staffRoleGrant.createMany({ data: added.map((role) => ({ userId, role, grantedBy: actorId, reason })) });
      if (await tx.staffRoleGrant.count({ where: { role: "md", user: { role: "admin", OR: [{ banned: false }, { banned: null }] } } }) === 0)
        throw new ConflictException("LAST_MD");
    });
    for (const role of added) await writeAudit({ action: "staff.role_granted", actorId, target: userId, details: { role, reason } });
    for (const role of removed) await writeAudit({ action: "staff.role_removed", actorId, target: userId, details: { role, reason } });
    // An exception is the change that creates a forbidden pair, not every later edit of someone who already holds one.
    if (!env.strict && hasForbiddenPair(wanted) && !hasForbiddenPair(current))
      await writeAudit({ action: "control_exception", actorId, target: userId, details: { roles: wanted, reason } });
  }

  @Get("settings")
  @Can("settings.edit")
  settings() { return readSettings(); }

  @Put("settings/:key")
  @Can("settings.edit")
  @HttpCode(204)
  async setSetting(@Param("key") key: string, @Body() body: { value?: unknown; reason?: unknown }, @Req() req: AdminReq) {
    if (!Object.hasOwn(SETTING_KEYS, key)) throw new NotFoundException();
    if (key === "office.closed_days") return setClosedDays(body.value, req.session.user.id); // marks the reservations of that time too
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (key === "credits.toman" && (reason.length < 3 || reason.length > 500)) throw new BadRequestException("REASON_REQUIRED"); // every price follows it
    await setSetting(key as SettingKey, body.value, req.session.user.id, undefined, key === "credits.toman" ? reason : undefined);
  }

  /** How many people have an office reservation in this closing; the card asks before it closes. */
  @Get("office-days/booked")
  @Can("settings.edit")
  async booked(@Query("closing") closing: unknown) { return { count: await bookedIn(String(closing)) }; }
}

/** What the signed-in person may do, for the portal menu. Any signed-in account; non-staff get empty lists. */
@Controller("me")
export class MePermissionsController {
  @Get("permissions")
  async permissions(@Session() s: UserSession) {
    const [person, env] = await Promise.all([loadPerson(s.user.id), loadEnv()]);
    if (person.accountType !== "staff") return { roles: [], actions: [] };
    return { roles: person.roles, actions: ACTIONS.filter((action) => decide(RULES, { person, action, env }).allowed) };
  }
}
