import { BadRequestException, Body, Controller, Get, HttpCode, NotFoundException, Param, Post, Put, Req, UseGuards } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { Session, type UserSession } from "@thallesp/nestjs-better-auth";
import type { Request } from "express";
import { AdminOnly } from "../auth/admin-only.decorator.js";
import { OpenInside } from "../auth/full-sign-in.guard.js";
import { config } from "../config.js";
import { activeLeaves } from "../leave/leave.service.js";
import { Can } from "../policy/can.decorator.js";
import { prisma } from "../prisma.js";
import { ACTIVE } from "../requests/rules.js";
import { tehranAt, tehranIso, tehranWeekday } from "../reservations/office-days.js";
import { couldTakeNow } from "../staff-messages/notify.js";
import { ApprovedTechnicianGuard } from "../technicians/approved.guard.js";
import { workingAdmins } from "../technicians/tech-work.js";

type State = "on_leave" | "busy" | "available" | "day_off" | "away" | "offline";

const TECHNICIAN = { role: "technician", OR: [{ banned: false }, { banned: null }] };
/** Approved technicians and the office staff who take requests. */
async function members(only?: string) {
  const approved = await prisma.technicianApplication.findMany({ where: { status: "approved", userId: only }, select: { userId: true } });
  return prisma.user.findMany({ where: { AND: [{ id: only }, { OR: [{ ...TECHNICIAN, id: { in: approved.map((a) => a.userId) } }, { id: { in: await workingAdmins() } }] }] },
    select: { id: true, name: true, role: true, isSenior: true, phoneNumber: true, staffPanel: { select: { lastSeenAt: true } } }, orderBy: { name: "asc" } });
}

/** Each weekday once, in order; 0 Sunday … 6 Saturday. */
async function setDaysOff(userId: string, raw: unknown, actorId: string, ip?: string) {
  if (!Array.isArray(raw) || !raw.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) throw new BadRequestException("INVALID_DAYS");
  const days = [...new Set(raw as number[])].sort();
  await prisma.$transaction(async (tx) => {
    const [old] = await tx.$queryRaw<{ daysOff: number[] }[]>`SELECT "daysOff" FROM technician_profile WHERE "userId" = ${userId} FOR UPDATE`;
    if (!old) throw new NotFoundException("PROFILE_NOT_FOUND");
    await tx.technicianProfile.update({ where: { userId }, data: { daysOff: days } });
    await tx.auditLog.create({ data: { action: "technician.days_off_set", actorId, target: userId, details: { from: old.daysOff, to: days }, ip: ip ?? null } });
  });
  return { days };
}

/** «تیم»: who is here, who is free, and what waits. */
@Controller("admin/team")
@OpenInside()
@AdminOnly()
export class TeamController {
  /** An open page asks every 15 seconds; like the message bell, not counted against the office's shared address. */
  @Get()
  @Can("team.contact")
  @SkipThrottle()
  async team() {
    const now = new Date(), people = await members(), ids = people.map((p) => p.id), fresh = (t?: Date | null) => !!t && now.getTime() - t.getTime() <= config.presenceFreshSeconds * 1000;
    const midnight = tehranAt(tehranIso(now), 0), queue = { status: { in: ["new" as const, "escalated" as const] }, isSample: false };
    const [presences, jobs, leaves, profiles, missed, waiting, unseen, stopped] = await Promise.all([
      prisma.technicianPresence.findMany({ where: { userId: { in: ids } } }),
      prisma.serviceRequest.findMany({ where: { assigneeId: { in: ids }, status: { in: ACTIVE } }, select: { id: true, code: true, claimedAt: true, assigneeId: true } }),
      activeLeaves(ids, now),
      prisma.technicianProfile.findMany({ where: { userId: { in: ids } }, select: { userId: true, daysOff: true } }),
      prisma.staffMessage.groupBy({ by: ["userId"], where: { userId: { in: ids }, kind: "request_new", createdAt: { gte: midnight }, notTakenAt: { gte: midnight } }, _count: true }),
      prisma.serviceRequest.aggregate({ where: queue, _count: true, _min: { createdAt: true } }),
      prisma.teamMessage.groupBy({ by: ["technicianId"], where: { fromOffice: false, seenAt: null }, _count: true }),
      prisma.technicianApplication.findMany({ where: { status: { in: ["suspended", "revoked"] } }, select: { userId: true } }),
    ]);
    const unread = (id: string) => unseen.find((m) => m.technicianId === id)?._count ?? 0;
    // work stopped, and a chat that is still kept: the office can go on reading it
    const past = await prisma.user.findMany({ where: { id: { in: stopped.map((a) => a.userId), notIn: ids }, teamMessages: { some: {} } }, select: { id: true, name: true }, orderBy: { name: "asc" } });
    const rows = people.map((u) => {
      const p = presences.find((x) => x.userId === u.id), job = jobs.find((j) => j.assigneeId === u.id), leaveUntil = leaves.get(u.id) ?? null;
      const daysOff = u.role === "technician" ? profiles.find((x) => x.userId === u.id)?.daysOff ?? [] : null, dayOff = !!daysOff?.includes(tehranWeekday(now));
      const available = !!p?.available && fresh(p.lastSeenAt), seen = [p?.lastSeenAt, u.staffPanel?.lastSeenAt].filter((t) => !!t).sort((a, b) => b!.getTime() - a!.getTime())[0] ?? null;
      const state: State = leaveUntil ? "on_leave" : job ? "busy" : available ? "available" : dayOff ? "day_off" : fresh(seen) ? "away" : "offline";
      return { id: u.id, name: u.name, staff: u.role === "admin", isSenior: u.isSenior === true, state, leaveUntil, job: job ? { id: job.id, code: job.code, since: job.claimedAt } : null,
        freeSince: state === "available" ? p!.freeSince : null, lastSeenAt: seen, notTaken: missed.find((m) => m.userId === u.id)?._count ?? 0, daysOff, dayOff, hasPhone: !!u.phoneNumber, unread: unread(u.id) };
    });
    const free = await couldTakeNow(prisma, rows.filter((r) => r.state === "available").map((r) => r.id)); // not over the debt limit, as the website counts
    return { waiting: { count: waiting._count, oldestAt: waiting._min.createdAt }, free: free.length, people: rows, stopped: past.map((u) => ({ ...u, unread: unread(u.id) })) };
  }

  /** The number, only when asked for; each view is recorded, or there is no number. */
  @Post(":userId/phone")
  @Can("team.contact")
  @HttpCode(200)
  async phone(@Param("userId") userId: string, @Session() s: UserSession, @Req() req: Request) {
    const [u] = await members(userId);
    if (!u?.phoneNumber) throw new NotFoundException();
    return prisma.$transaction(async (tx) => {
      await tx.auditLog.create({ data: { action: "technician.phone_viewed", actorId: s.user.id, target: userId, ip: req.ip ?? null } });
      return { phone: u.phoneNumber };
    });
  }

  @Put(":userId/days-off")
  @Can("team.contact")
  async daysOff(@Param("userId") userId: string, @Body() b: { days?: unknown }, @Session() s: UserSession, @Req() req: Request) {
    const [u] = await members(userId);
    if (u?.role !== "technician") throw new NotFoundException();
    return setDaysOff(userId, b.days, s.user.id, req.ip);
  }
}

/** A technician's own weekly days off. */
@Controller("technician/days-off")
@OpenInside()
@UseGuards(ApprovedTechnicianGuard)
export class TechnicianDaysOffController {
  @Get()
  async mine(@Session() s: UserSession) {
    return { days: (await prisma.technicianProfile.findUnique({ where: { userId: s.user.id }, select: { daysOff: true } }))?.daysOff ?? [] };
  }

  @Put()
  save(@Body() b: { days?: unknown }, @Session() s: UserSession, @Req() req: Request) { return setDaysOff(s.user.id, b.days, s.user.id, req.ip); }
}
