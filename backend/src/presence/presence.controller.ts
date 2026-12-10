import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Post, UseGuards } from "@nestjs/common";
import { SkipThrottle, Throttle } from "@nestjs/throttler";
import { AllowAnonymous, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { activeLeave } from "../leave/leave.service.js";
import { TechWorkGuard } from "../technicians/tech-work.js";

/** Online = approved technician or admin with two-step, not banned, switched to available, heartbeat within presenceFreshSeconds, not on approved leave (Q-T2). */
export async function onlineCount(now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - config.presenceFreshSeconds * 1000);
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM technician_presence p
    JOIN "user" u ON u.id = p."userId"
    LEFT JOIN technician_application a ON a."userId" = p."userId"
    WHERE p.available AND p."lastSeenAt" >= ${since} AND u.banned IS NOT TRUE
      AND ((u.role = 'technician' AND a.status = 'approved') OR (u.role = 'admin' AND u."twoFactorEnabled"))
      AND NOT EXISTS (SELECT 1 FROM leave_request l WHERE l."technicianId" = p."userId" AND l.status = 'approved'
        AND l."startsAt" <= ${now} AND COALESCE(l."endedAt", l."startsAt" + make_interval(hours => l.hours)) > ${now})`;
  return row.n;
}

let cached: { n: number; at: number } | null = null;
/** C-16: the public count is computed at most once per presenceCacheMs, however many tabs ask. `count` is injectable for tests. */
export async function cachedOnlineCount(nowMs = Date.now(), count: () => Promise<number> = () => onlineCount(new Date(nowMs))): Promise<number> {
  if (cached && nowMs - cached.at < config.presenceCacheMs) return cached.n;
  const n = await count();
  cached = { n, at: nowMs };
  return n;
}
export function resetOnlineCache() { cached = null; }

@Controller("presence")
export class PresenceController {
  /** Public: a number only, never names (A-22). */
  @Get()
  @AllowAnonymous()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async online() {
    return { online: await cachedOnlineCount() };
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
    const onLeave = b.available && !!(await activeLeave(s.user.id));
    const data = { available: b.available && !onLeave, lastSeenAt: new Date() };
    const before = await prisma.technicianPresence.findUnique({ where: { userId: s.user.id }, select: { available: true } });
    await prisma.technicianPresence.upsert({ where: { userId: s.user.id }, create: { userId: s.user.id, ...data }, update: data });
    if (before?.available !== data.available) resetOnlineCache();   // a switch on or off shows in the public count at once; plain heartbeats keep the cache
    if (onLeave) throw new ConflictException("ON_LEAVE");
    return { available: b.available };
  }
}
