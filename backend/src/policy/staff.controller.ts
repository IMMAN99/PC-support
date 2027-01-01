import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Put,
  Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { writeAudit } from "../audit/audit.js";
import { prisma } from "../prisma.js";
import { bookedIn, setClosedDays } from "../reservations/closing.js";
import { Can } from "./can.decorator.js";
import { decide } from "./engine.js";
import { isGrant, isManager, pairsHeld, tidy } from "./jobs.js";
import { ACCESS, loadEnv, loadPerson, readSettings, setSetting, SETTING_KEYS, type SettingKey } from "./load.js";
import { ACTIONS, RULES } from "./rules.js";
import { changeSetting, onSettingsPage, settingsPage } from "./settings-page.js";
import { settle, skipOf } from "./skip.js";

type AdminReq = Request & { session: { user: { id: string } } };
/** `md` stands for the admin level next to the jobs: one list is easier to compare. */
const ADMIN = "md";
const listOf = (v: unknown): string[] | null => {
  const { admin, jobs } = (v ?? {}) as { admin?: unknown; jobs?: unknown };
  return typeof admin === "boolean" && Array.isArray(jobs) && jobs.every(isGrant) ? [...tidy(jobs), ...(admin ? [ADMIN] : [])] : null;
};
const accessNow = async (db: Pick<typeof prisma, "user">, userId: string): Promise<string[]> => {
  const u = await db.user.findUniqueOrThrow({ where: { id: userId }, select: ACCESS });
  return [...u.staffJobs.map((j) => j.job).filter(isGrant), ...(u.staffRoles.length ? [ADMIN] : [])];
};
/** Pairs of jobs that check each other which this change brings together: as single jobs (only a manager may hold both), and counting departments too. */
const newPairs = (current: string[], wanted: string[]) => {
  const single = (g: string[]) => g.filter((j) => !isManager(j)), added = (from: string[], to: string[]) => pairsHeld(to).filter((p) => !pairsHeld(from).includes(p));
  return { single: added(single(current), single(wanted)), all: added(current, wanted) };
};
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

@Controller("admin")
@AdminOnly()
export class StaffController {
  @Get("staff")
  @Can("staff.grant_role")
  async list() {
    const users = await prisma.user.findMany({ where: { role: "admin", OR: [{ banned: false }, { banned: null }] }, orderBy: { createdAt: "asc" },
      select: { id: true, name: true, isOwner: true, ...ACCESS } });
    return users.map((u) => ({ userId: u.id, name: u.name, isOwner: u.isOwner, isAdmin: u.staffRoles.length > 0, jobs: u.staffJobs.map((j) => j.job).filter(isGrant).sort() }));
  }

  /** Replaces one staff member's access. `was` is what the screen showed: somebody else's change in the meantime is never undone silently. */
  @Put("staff/:userId/jobs")
  @Can("staff.grant_role")
  @HttpCode(204)
  async setJobs(@Param("userId") userId: string, @Body() body: { admin?: unknown; jobs?: unknown; was?: unknown; reason?: unknown }, @Req() req: AdminReq) {
    const wanted = listOf(body), was = listOf(body.was);
    if (!wanted || !was) throw new BadRequestException("INVALID_JOB");
    const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    if (reason.length < 3) throw new BadRequestException("REASON_REQUIRED"); // the portal says «حداقل ۳ حرف»
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, banned: true, isOwner: true } });
    if (!target || target.role !== "admin" || target.banned) throw new NotFoundException();
    const current = await accessNow(prisma, userId);
    if (!same(tidy(current), tidy(was))) throw new ConflictException("CHANGED_MEANWHILE");

    const actorId = req.session.user.id;
    const [person, env] = await Promise.all([loadPerson(actorId), loadEnv()]);
    const added = wanted.filter((j) => !current.includes(j)), removed = current.filter((j) => !wanted.includes(j)), pairs = newPairs(current, wanted);
    await settle(prisma, { person, env, action: "staff.grant_role", reason, skip: skipOf(req), target: userId, records: [{
      targetUserId: userId, targetOwner: target.isOwner, touchesAdmin: [...added, ...removed].includes(ADMIN), checksThemselves: pairs.single.length > 0 }] });
    if (!added.length && !removed.length) return;

    await prisma.$transaction(async (tx) => {
      // One change at a time, so two admins removing each other cannot leave the company without one (as admin removal, C-09).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff_roles'))`;
      if (!await tx.user.count({ where: { id: userId, role: "admin", OR: [{ banned: false }, { banned: null }] } })) throw new NotFoundException(); // removed meanwhile
      if (!same(await accessNow(tx, userId), current)) throw new ConflictException("CHANGED_MEANWHILE");
      await tx.staffJob.deleteMany({ where: { userId, job: { in: removed } } });
      await tx.staffJob.createMany({ data: added.filter((j) => j !== ADMIN).map((job) => ({ userId, job, grantedBy: actorId, reason })) });
      if (removed.includes(ADMIN)) await tx.staffRoleGrant.deleteMany({ where: { userId, role: ADMIN } });
      if (added.includes(ADMIN)) await tx.staffRoleGrant.create({ data: { userId, role: ADMIN, grantedBy: actorId, reason } });
      if (await tx.staffRoleGrant.count({ where: { role: ADMIN, user: { role: "admin", OR: [{ banned: false }, { banned: null }] } } }) === 0)
        throw new ConflictException("LAST_MD");
    });
    for (const job of added) await writeAudit({ action: "staff.job_granted", actorId, target: userId, details: { job, reason } });
    for (const job of removed) await writeAudit({ action: "staff.job_removed", actorId, target: userId, details: { job, reason } });
    // An exception is the change that lets one person hold both sides of a check, not every later edit of someone who already does.
    const exceptions = [...new Set([...pairs.single, ...pairs.all])];
    if (exceptions.length) await writeAudit({ action: "control_exception", actorId, target: userId, details: { pairs: exceptions, jobs: wanted, reason } });
  }

  @Get("settings")
  @Can("settings.edit")
  settings() { return readSettings(); }

  /** «تنظیمات» */
  @Get("settings/details")
  @Can("settings.edit")
  details() { return settingsPage(); }

  @Put("settings/:key")
  @Can("settings.edit")
  @HttpCode(204)
  async setSetting(@Param("key") key: string, @Body() body: { value?: unknown; was?: unknown; reason?: unknown }, @Req() req: AdminReq) {
    if (!Object.hasOwn(SETTING_KEYS, key)) throw new NotFoundException();
    if (key === "office.closed_days") return setClosedDays(body.value, req.session.user.id); // marks the reservations of that time too
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const onPage = onSettingsPage(key);
    if ((onPage || key === "credits.toman") && (reason.length < 3 || reason.length > 500)) throw new BadRequestException("REASON_REQUIRED"); // work, pay or prices follow it
    if (onPage) return changeSetting(key as SettingKey, body.value, body.was, req.session.user.id, reason);
    await setSetting(key as SettingKey, body.value, req.session.user.id, undefined, key === "credits.toman" ? reason : undefined);
  }

  /** How many people have an office reservation in this closing; the card asks before it closes. */
  @Get("office-days/booked")
  @Can("settings.edit")
  async booked(@Query("closing") closing: unknown) { return { count: await bookedIn(String(closing)) }; }
}

/** What the signed-in person may do, for the portal menu. Any signed-in account; others than staff get empty lists. */
@Controller("me")
export class MePermissionsController {
  @Get("permissions")
  async permissions(@Session() s: UserSession) {
    const [person, env] = await Promise.all([loadPerson(s.user.id), loadEnv()]);
    if (person.accountType !== "staff") return { admin: false, jobs: [], actions: [] };
    return { admin: person.admin, jobs: person.jobs.filter(isGrant), actions: ACTIONS.filter((action) => decide(RULES, { person, action, env }).allowed) };
  }
}
