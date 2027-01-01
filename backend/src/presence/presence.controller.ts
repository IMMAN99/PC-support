import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Post, UseGuards } from "@nestjs/common";
import { SkipThrottle, Throttle } from "@nestjs/throttler";
import { AllowAnonymous, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { config } from "../config.js";
import { ACTIVE } from "../requests/rules.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
import { activeLeave } from "../leave/leave.service.js";
import { tehranKey } from "../reservations/office-days.js";
import { overDebtLimit } from "../wallet/wallet.js";
import { canDoTechWork, TechWorkGuard, techActor } from "../technicians/tech-work.js";

/** Online = approved technician or admin with a second way to sign in, not banned, switched to available, heartbeat within presenceFreshSeconds, not on approved leave (Q-T2). */
export async function onlineCount(now = new Date(), freeOnly = false): Promise<number> {
  return (await onlineIds(now, freeOnly)).length;
}
async function onlineIds(now: Date, freeOnly: boolean): Promise<string[]> {
  const since = new Date(now.getTime() - config.presenceFreshSeconds * 1000);
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p."userId" AS id FROM technician_presence p
    JOIN "user" u ON u.id = p."userId"
    LEFT JOIN technician_application a ON a."userId" = p."userId"
    WHERE p.available AND p."lastSeenAt" >= ${since} AND u.banned IS NOT TRUE
      AND ((u.role = 'technician' AND a.status = 'approved') OR (u.role = 'admin' AND (u."twoFactorEnabled" OR u."phoneNumberVerified")))
      AND NOT EXISTS (SELECT 1 FROM leave_request l WHERE l."technicianId" = p."userId" AND l.status = 'approved'
        AND l."startsAt" <= ${now} AND COALESCE(l."endedAt", l."startsAt" + make_interval(hours => l.hours)) > ${now})
      AND NOT (${freeOnly} AND EXISTS (SELECT 1 FROM service_request r WHERE r."assigneeId" = p."userId" AND r.status::text = ANY(${ACTIVE})))`;
  return rows.map((r) => r.id);
}
/** Online, without an active request and not over the debt limit: could claim right now (urgent design §9 rule 10). */
export async function freeNowCount(now = new Date()): Promise<number> {
  const over = await Promise.all((await onlineIds(now, true)).map((id) => overDebtLimit(prisma, id)));
  return over.filter((o) => !o).length;
}

let cached: { n: number; at: number } | null = null;
let cachedFree: { n: number; at: number } | null = null;
/** C-16: the public count is computed at most once per presenceCacheMs, however many tabs ask. `count` is injectable for tests. */
export async function cachedOnlineCount(nowMs = Date.now(), count: () => Promise<number> = () => onlineCount(new Date(nowMs))): Promise<number> {
  if (cached && nowMs - cached.at < config.presenceCacheMs) return cached.n;
  const n = await count();
  cached = { n, at: nowMs };
  return n;
}
async function cachedFreeNow(nowMs = Date.now()): Promise<number> {
  if (!cachedFree || nowMs - cachedFree.at >= config.presenceCacheMs) cachedFree = { n: await freeNowCount(new Date(nowMs)), at: nowMs };
  return cachedFree.n;
}
export function resetOnlineCache() { cached = cachedFree = null; }

@Controller("presence")
export class PresenceController {
  /** Public: numbers and the days the office is closed, never names (A-22). The fees and minutes are what the forms offer or announce («urgent», a home visit). */
  @Get()
  @AllowAnonymous()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async online() {
    const s = await readSettings();
    const today = tehranKey(new Date()), closed = (s["office.closed_days"] as string[]).filter((d) => d.slice(0, 10) >= today);
    return { online: await cachedOnlineCount(), freeNow: await cachedFreeNow(), urgentFeeCredits: s["urgent.fee_credits"], urgentMinutes: s["urgent.deadline_minutes"],
      visitFeeCredits: s["jobs.visit_fee_credits"], creditToman: s["credits.toman"], officeClosedDays: closed.filter((d) => d.length === 10), // whole days only: a tab opened before an update knows no times
      officeClosesEarly: Object.fromEntries(closed.filter((d) => d.length > 10).map((d) => [d.slice(0, 10), d.slice(11)])) };
  }

  @Get("me")
  @UseGuards(TechWorkGuard)
  async me(@Session() s: UserSession) {
    const p = await prisma.technicianPresence.findUnique({ where: { userId: s.user.id } });
    const leave = await activeLeave(s.user.id);
    return { available: !!p?.available && !leave, onLeaveUntil: leave?.until.toISOString() ?? null };
  }

  /** Switch and heartbeat in one: the portal sends the current choice every 30 s. */
  @Post("heartbeat")
  @HttpCode(200)
  @UseGuards(TechWorkGuard)
  @SkipThrottle()
  async heartbeat(@Session() s: UserSession, @Body() b: Record<string, unknown>) {
    if (typeof b?.available !== "boolean") throw new BadRequestException("FIELD_REQUIRED:available");
    if (b.available) await techActor(s.user.id, await canDoTechWork(s.user as never)); // an admin who can't take requests isn't shown as online
    const onLeave = b.available && !!(await activeLeave(s.user.id));
    const data = { available: b.available && !onLeave, lastSeenAt: new Date() };
    const before = await prisma.technicianPresence.findUnique({ where: { userId: s.user.id } });
    // without a break since then, as far as the heartbeats say; the end of a job writes it too (notify.ts)
    const goesOn = before?.available && before.freeSince && data.lastSeenAt.getTime() - before.lastSeenAt.getTime() <= config.presenceFreshSeconds * 1000;
    if (data.available && !goesOn) Object.assign(data, { freeSince: data.lastSeenAt });
    await prisma.technicianPresence.upsert({ where: { userId: s.user.id }, create: { userId: s.user.id, ...data }, update: data });
    if (before?.available !== data.available) resetOnlineCache();   // a switch on or off shows in the public count at once; plain heartbeats keep the cache
    if (onLeave) throw new ConflictException("ON_LEAVE");
    return { available: b.available };
  }
}
