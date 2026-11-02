import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Post, UseGuards } from "@nestjs/common";
import { SkipThrottle, Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { AllowAnonymous, Session, type UserSession } from "@thallesp/nestjs-better-auth";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { activeLeave } from "../leave/leave.service.js";
import { ApprovedTechnicianGuard } from "../technicians/approved.guard.js";

/** Online = approved, not banned technician, switched to available, heartbeat within presenceFreshSeconds, not on approved leave (Q-T2). */
export async function onlineCount(now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - config.presenceFreshSeconds * 1000);
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM technician_presence p
    JOIN "user" u ON u.id = p."userId"
    JOIN technician_application a ON a."userId" = p."userId"
    WHERE p.available AND p."lastSeenAt" >= ${since}
      AND u.role = 'technician' AND u.banned IS NOT TRUE AND a.status = 'approved'
      AND NOT EXISTS (SELECT 1 FROM leave_request l WHERE l."technicianId" = p."userId" AND l.status = 'approved'
        AND l."startsAt" <= ${now} AND COALESCE(l."endedAt", l."startsAt" + make_interval(hours => l.hours)) > ${now})`;
  return row.n;
}

@Controller("presence")
export class PresenceController {
  /** Public: a number only, never names (A-22). */
  @Get()
  @AllowAnonymous()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async online() {
    return { online: await onlineCount() };
  }

  @Get("me")
  @UseGuards(ApprovedTechnicianGuard)
  async me(@Session() s: UserSession) {
    const p = await prisma.technicianPresence.findUnique({ where: { userId: s.user.id } });
    const leave = await activeLeave(s.user.id);
    return { available: !!p?.available && !leave, onLeaveUntil: leave?.until.toISOString() ?? null };
  }

  /** Switch and heartbeat in one: the portal sends the current choice every 30 s. */
  @Post("heartbeat")
  @HttpCode(200)
  @UseGuards(ApprovedTechnicianGuard)
  @SkipThrottle()
  async heartbeat(@Session() s: UserSession, @Body() b: Record<string, unknown>) {
    if (typeof b?.available !== "boolean") throw new BadRequestException("FIELD_REQUIRED:available");
    const onLeave = b.available && !!(await activeLeave(s.user.id));
    const data = { available: b.available && !onLeave, lastSeenAt: new Date() };
    await prisma.technicianPresence.upsert({ where: { userId: s.user.id }, create: { userId: s.user.id, ...data }, update: data });
    if (onLeave) throw new ConflictException("ON_LEAVE");
    return { available: b.available };
  }
}
