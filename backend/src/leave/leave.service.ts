import { BadRequestException, ConflictException, HttpException, HttpStatus, NotFoundException } from "@nestjs/common";
import type { LeaveRequest } from "../generated/prisma/client.js";
import { config } from "../config.js";
import { holders, notify } from "../staff-messages/notify.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { requireReason } from "../change-requests/change-requests.service.js";

const HOUR = 3_600_000;
const MAX_HOURS = 10;
const MAX_PENDING = 5;
const MAX_PER_DAY = 20; // created per 24 h: cancel-and-ask-again cannot grow the table and the audit log without end (audit SA-21)
/** An ISO instant with an explicit offset (the portal sends Tehran's +03:30); a bare local time would depend on the server's zone. */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** The effective end: the approved early end if there is one, else start + hours. Every end comparison goes through here (the SQL in onlineCount mirrors it with COALESCE). */
export const endOf = (l: Pick<LeaveRequest, "startsAt" | "hours" | "endedAt">) => l.endedAt ?? new Date(l.startsAt.getTime() + l.hours * HOUR);

/** An end request counts as waiting only while the leave runs; once the leave is over by itself the request is moot. */
const endRequestPending = (l: Pick<LeaveRequest, "endRequestedAt" | "endDecision" | "startsAt" | "hours" | "endedAt">, now = new Date()) =>
  !!l.endRequestedAt && !l.endDecision && endOf(l) > now;

/** Optional free text: trimmed, empty becomes null, at most 300 characters. */
function optionalReason(raw: unknown): string | null {
  if (raw != null && typeof raw !== "string") throw new BadRequestException("INVALID_TEXT");
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (reason.length > 300) throw new BadRequestException("REASON_TOO_LONG");
  return reason || null;
}

/** What a technician sees of a leave request. */
export const toView = (l: LeaveRequest) => ({
  id: l.id, startsAt: l.startsAt, hours: l.hours, reason: l.reason, status: l.status, decisionReason: l.decisionReason, createdAt: l.createdAt,
  endRequestedAt: l.endRequestedAt, endRequestReason: l.endRequestReason, endDecision: l.endDecision, endDecisionReason: l.endDecisionReason, endedAt: l.endedAt,
});

/** Approved leave that covers `now` (start counts, end does not); `until` is the latest end of the leave covering `now`. */
export async function activeLeave(technicianId: string, now = new Date()): Promise<{ until: Date } | null> {
  const until = (await activeLeaves([technicianId], now)).get(technicianId);
  return until ? { until } : null;
}
/** The same for several people at once: who is on leave, and until when. */
export async function activeLeaves(ids: string[], now = new Date()): Promise<Map<string, Date>> {
  const rows = await prisma.leaveRequest.findMany({
    where: { technicianId: { in: ids }, status: "approved", startsAt: { lte: now, gt: new Date(now.getTime() - MAX_HOURS * HOUR) } },
  });
  const until = new Map<string, Date>();
  for (const l of rows) { const end = endOf(l); if (end > now && end > (until.get(l.technicianId) ?? now)) until.set(l.technicianId, end); }
  return until;
}

export const listFor = async (technicianId: string) =>
  (await prisma.leaveRequest.findMany({ where: { technicianId }, orderBy: { createdAt: "desc" }, take: config.adminListLimit })).map(toView);

export async function create(technicianId: string, body: Record<string, unknown>) {
  const { hours, reason: rawReason, startsAt: rawStart } = body ?? {};
  if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) throw new BadRequestException("LEAVE_HOURS");
  const reason = optionalReason(rawReason);
  const startsAt = typeof rawStart === "string" && ISO_WITH_ZONE.test(rawStart) ? new Date(rawStart) : null;
  if (!startsAt || isNaN(startsAt.getTime())) throw new BadRequestException("INVALID_DATE");
  if (startsAt.getTime() < Date.now()) throw new BadRequestException("LEAVE_IN_PAST");

  // One technician cannot fill the admin's waiting list: at most MAX_PENDING undecided requests at a time.
  if (await prisma.leaveRequest.count({ where: { technicianId, status: "pending" } }) >= MAX_PENDING) throw new ConflictException("TOO_MANY_PENDING_LEAVES");
  if (await prisma.leaveRequest.count({ where: { technicianId, createdAt: { gte: new Date(Date.now() - 24 * HOUR) } } }) >= MAX_PER_DAY) throw new HttpException("TOO_MANY_ATTEMPTS", HttpStatus.TOO_MANY_REQUESTS);
  const row = await prisma.$transaction(async (tx) => {
    const row = await tx.leaveRequest.create({ data: { technicianId, startsAt, hours, reason } });
    await notify(tx, "leave_asked", row.id, await holders(tx, "leave.decide"), { by: technicianId });
    return row;
  });
  await writeAudit({ action: "leave.requested", actorId: technicianId, target: row.id, details: { startsAt: startsAt.toISOString(), hours } });
  return toView(row);
}

/** Pending, or approved and not started yet; decided from the expected status in one guarded update. */
export async function cancel(technicianId: string, id: string) {
  const row = await prisma.leaveRequest.findFirst({ where: { id, technicianId } });
  if (!row) throw new NotFoundException("LEAVE_NOT_FOUND"); // also when it belongs to someone else
  const { count } = await prisma.leaveRequest.updateMany({
    where: { id, technicianId, OR: [{ status: "pending" }, { status: "approved", startsAt: { gt: new Date() } }] },
    data: { status: "cancelled" },
  });
  if (count !== 1) throw new ConflictException("NOT_CANCELLABLE");
  await writeAudit({ action: "leave.cancelled", actorId: technicianId, target: id, details: { was: row.status } });
}

/** The technician asks to end an approved leave that is running; one open request at a time, a rejected one may be asked again. */
export async function requestEnd(technicianId: string, id: string, body: Record<string, unknown>) {
  const reason = optionalReason(body?.reason);
  const row = await prisma.leaveRequest.findFirst({ where: { id, technicianId } });
  if (!row) throw new NotFoundException("LEAVE_NOT_FOUND"); // also when it belongs to someone else
  const now = new Date();
  if (row.status !== "approved" || row.startsAt > now || endOf(row) <= now) throw new ConflictException("NOT_ENDABLE");
  if (endRequestPending(row, now)) throw new ConflictException("END_REQUEST_OPEN");
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.leaveRequest.updateMany({
      // running now: started, and the natural end (start + hours) still ahead; hours never change
      where: { id, technicianId, status: "approved", endedAt: null, startsAt: { lte: now, gt: new Date(now.getTime() - row.hours * HOUR) }, OR: [{ endRequestedAt: null }, { endDecision: { not: null } }] },
      data: { endRequestedAt: now, endRequestReason: reason, endDecision: null, endDecidedBy: null, endDecidedAt: null, endDecisionReason: null },
    });
    if (count !== 1) throw new ConflictException("END_REQUEST_OPEN");
    await notify(tx, "leave_asked", id, await holders(tx, "leave.decide"), { by: technicianId });
  });
  await writeAudit({ action: "leave.end_requested", actorId: technicianId, target: id });
}

async function decideEnd(adminId: string, id: string, decision: "approved" | "rejected", endDecisionReason: string | null) {
  const row = await prisma.leaveRequest.findUnique({ where: { id } });
  if (!row) throw new NotFoundException("LEAVE_NOT_FOUND");
  if (!row.endRequestedAt || row.endDecision) throw new ConflictException("NO_END_REQUEST");
  const now = new Date();
  if (endOf(row) <= now) throw new ConflictException("LEAVE_ENDED");
  const { count } = await prisma.leaveRequest.updateMany({
    // hours never change, so "startsAt > now - hours" is the natural end still ahead: a leave that runs out meanwhile loses the race
    where: { id, status: "approved", endedAt: null, endDecision: null, endRequestedAt: { not: null }, startsAt: { gt: new Date(now.getTime() - row.hours * HOUR) } },
    data: { endDecision: decision, endDecidedBy: adminId, endDecidedAt: now, endDecisionReason, ...(decision === "approved" ? { endedAt: now } : {}) },
  });
  if (count !== 1) throw new ConflictException("NO_END_REQUEST");
  await writeAudit({ action: `leave.end_${decision}`, actorId: adminId, target: id });
}

export const approveEnd = (adminId: string, id: string) => decideEnd(adminId, id, "approved", null);

export const rejectEnd = (adminId: string, id: string, reasonInput: unknown) => decideEnd(adminId, id, "rejected", requireReason(reasonInput));

async function decide(adminId: string, id: string, status: "approved" | "rejected", decisionReason: string | null) {
  const row = await prisma.leaveRequest.findUnique({ where: { id } });
  if (!row) throw new NotFoundException("LEAVE_NOT_FOUND");
  // A window that is already over cannot be granted (rejecting it stays possible); only a still-pending row is checked, so decided ones answer NOT_PENDING.
  if (status === "approved" && row.status === "pending" && endOf(row).getTime() <= Date.now()) throw new ConflictException("LEAVE_ENDED");
  const { count } = await prisma.leaveRequest.updateMany({
    where: { id, status: "pending" }, data: { status, decidedBy: adminId, decidedAt: new Date(), decisionReason },
  });
  if (count !== 1) throw new ConflictException("NOT_PENDING");
  await writeAudit({ action: `leave.${status}`, actorId: adminId, target: id });
}

export const approve = (adminId: string, id: string) => decide(adminId, id, "approved", null);

export async function reject(adminId: string, id: string, reasonInput: unknown) {
  await decide(adminId, id, "rejected", requireReason(reasonInput));
}

/** Waiting requests (and approved leave with an open end request) first, then by start; each row names the other approved leave that intersects its window. */
export async function adminList() {
  const now = new Date();
  // C-18: every row still waiting for a decision (never cut), plus the newest history of the last 90 days up to the cap; shown by start time.
  const waitingWhere = { OR: [{ status: "pending" as const }, { status: "approved" as const, endRequestedAt: { not: null }, endDecision: null }] };
  const include = { technician: { select: { id: true, name: true } } };
  const [open, history] = await Promise.all([
    prisma.leaveRequest.findMany({ where: waitingWhere, include }), // bounded by MAX_PENDING per technician
    prisma.leaveRequest.findMany({ where: { startsAt: { gte: new Date(now.getTime() - 90 * 24 * HOUR) }, NOT: waitingWhere }, include, orderBy: { startsAt: "desc" }, take: config.adminListLimit }),
  ]);
  const rows = [...open, ...history].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const approved = rows.filter((r) => r.status === "approved");
  const waiting = (r: LeaveRequest) => (r.status === "pending" || endRequestPending(r, now) ? 0 : 1);
  return rows.sort((a, b) => waiting(a) - waiting(b)).map(({ technician, ...r }) => ({
    ...toView(r), technician,
    overlaps: approved.filter((o) => o.id !== r.id && o.startsAt < endOf(r) && r.startsAt < endOf(o))
      .map((o) => ({ id: o.id, technicianName: o.technician.name, startsAt: o.startsAt, hours: o.hours })),
  }));
}
