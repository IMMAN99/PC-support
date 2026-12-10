import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { RequestStatus } from "../generated/prisma/enums.js";
import { Prisma } from "../generated/prisma/client.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";

export type RequestActor = { kind: "technician" | "admin"; id: string; isSenior?: boolean; onSite?: boolean };

/** Allowed moves (S4 preview §2). "by" says who may make the move; claim/assign/release/unassign have their own functions. */
export const REQUEST_MOVES: ReadonlyArray<{ from: RequestStatus[]; to: RequestStatus; by: Array<RequestActor["kind"]> }> = [
  { from: ["assigned"], to: "in_progress", by: ["technician"] },
  { from: ["in_progress"], to: "waiting_customer", by: ["technician"] },
  { from: ["waiting_customer"], to: "in_progress", by: ["technician"] },
  { from: ["assigned", "in_progress", "waiting_customer"], to: "escalated", by: ["technician"] },
  { from: ["in_progress", "waiting_customer"], to: "appointment_scheduled", by: ["technician"] },
  { from: ["in_progress", "waiting_customer", "appointment_scheduled"], to: "resolved", by: ["technician", "admin"] },
  { from: ["assigned", "in_progress", "waiting_customer", "appointment_scheduled"], to: "cancelled", by: ["technician", "admin"] },
  { from: ["new", "escalated"], to: "cancelled", by: ["admin"] },
];

export interface MoveInput { note?: string; publicNote?: string; appointmentKind?: string; appointmentAt?: string }

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** One atomic update guarded by the expected status (and assignee); history + audit in the same transaction. */
async function apply(id: string, from: RequestStatus, where: Prisma.ServiceRequestWhereInput, data: Prisma.ServiceRequestUpdateManyMutationInput,
                     actorId: string | null, to: RequestStatus, note: string | null, action: string) {
  try {
    return await prisma.$transaction(async (tx) => {
      const res = await tx.serviceRequest.updateMany({ where: { id, status: from, ...where }, data: { ...data, status: to } });
      if (res.count !== 1) throw new ConflictException("STATUS_CHANGED");
      await tx.requestEvent.create({ data: { requestId: id, actorId, fromStatus: from, toStatus: to, note } });
      await tx.auditLog.create({ data: { action, actorId, target: id, details: { from, to } } });
      return tx.serviceRequest.findUniqueOrThrow({ where: { id } });
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictException("ONE_ACTIVE_ONLY");
    throw e;
  }
}

async function load(id: string) {
  const r = await prisma.serviceRequest.findUnique({ where: { id } });
  if (!r) throw new NotFoundException("REQUEST_NOT_FOUND");
  return r;
}

/** A-25 + A-26: approved technicians claim `new`; only seniors claim `escalated`. */
export async function claim(id: string, actor: RequestActor) {
  const r = await load(id);
  if (r.status === "escalated" && !actor.isSenior) throw new ForbiddenException("SENIORS_ONLY");
  if (r.type === "onsite" && actor.onSite === false) throw new ForbiddenException("ONSITE_NOT_ALLOWED");
  if (r.status !== "new" && r.status !== "escalated") throw new ConflictException("ALREADY_TAKEN");
  return apply(id, r.status, { assigneeId: null }, { assigneeId: actor.id, claimedAt: new Date(), waitingSince: null },
    actor.id, "assigned", null, "request.claimed").catch((e) => {
      if (e instanceof ConflictException && (e.message === "STATUS_CHANGED")) throw new ConflictException("ALREADY_TAKEN");
      throw e;
    });
}

export async function adminAssign(id: string, technicianId: string, adminId: string) {
  const r = await load(id);
  if (r.status !== "new" && r.status !== "escalated") throw new ConflictException("NOT_ASSIGNABLE");
  const tech = await prisma.user.findUnique({ where: { id: technicianId } });
  const app = await prisma.technicianApplication.findUnique({ where: { userId: technicianId } });
  const okTarget = tech?.role === "admin" ? !!tech.twoFactorEnabled && !tech.banned : tech?.role === "technician" && app?.status === "approved" && !tech.banned;
  if (!tech || !okTarget) throw new ConflictException("NOT_AN_APPROVED_TECHNICIAN");
  if (r.status === "escalated" && !tech.isSenior && tech.role !== "admin") throw new ConflictException("SENIORS_ONLY");
  if (r.type === "onsite" && tech.role !== "admin" && !(await prisma.technicianProfile.findUnique({ where: { userId: technicianId }, select: { onSite: true } }))?.onSite) {
    throw new ConflictException("NOT_ONSITE_TECHNICIAN");
  }
  return apply(id, r.status, { assigneeId: null }, { assigneeId: technicianId, claimedAt: new Date(), waitingSince: null },
    adminId, "assigned", `assigned by admin`, "request.assigned");
}

/** Owner decision 2026-10-20: release any time while `assigned`, or from `waiting_customer` after 15 minutes. */
export async function release(id: string, actor: RequestActor) {
  const r = await load(id);
  if (r.assigneeId !== actor.id) throw new ForbiddenException("NOT_YOUR_REQUEST");
  if (r.status === "waiting_customer") {
    const ready = (r.waitingSince?.getTime() ?? Date.now()) + config.releaseAfterWaitingMinutes * 60_000;
    if (Date.now() < ready) throw new ConflictException(`RELEASE_AFTER:${new Date(ready).toISOString()}`);
  } else if (r.status !== "assigned") {
    throw new ConflictException("NOT_RELEASABLE");
  }
  return apply(id, r.status, { assigneeId: actor.id }, { assigneeId: null, claimedAt: null, waitingSince: null },
    actor.id, "new", "released to queue", "request.released");
}

export async function adminUnassign(id: string, adminId: string) {
  const r = await load(id);
  if (!["assigned", "in_progress", "waiting_customer"].includes(r.status)) throw new ConflictException("NOT_ASSIGNED");
  return apply(id, r.status, {}, { assigneeId: null, claimedAt: null, waitingSince: null }, adminId, "new", "unassigned by admin", "request.unassigned");
}

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

export async function move(id: string, to: RequestStatus, actor: RequestActor, input: MoveInput) {
  const r = await load(id);
  if (actor.kind === "technician" && r.assigneeId !== actor.id) throw new ForbiddenException("NOT_YOUR_REQUEST");
  // Technician-only moves on a request that is not the admin's own: same refusal a technician gets.
  if (actor.kind === "admin" && !REQUEST_MOVES.some((m) => m.to === to && m.by.includes("admin"))) throw new ForbiddenException("NOT_YOUR_REQUEST");
  const rule = REQUEST_MOVES.find((m) => m.to === to && m.from.includes(r.status) && m.by.includes(actor.kind));
  if (!rule) throw new ConflictException(`MOVE_NOT_ALLOWED:${r.status}->${to}`);

  const note = text(input.note, 1000);
  const data: Prisma.ServiceRequestUpdateManyMutationInput = {};
  if (input.publicNote !== undefined) data.publicNote = text(input.publicNote, 500);
  if (to === "waiting_customer") data.waitingSince = new Date();
  if (to === "in_progress") data.waitingSince = null;
  if (to === "escalated") {
    if (!note) throw new ConflictException("NOTE_REQUIRED");
    Object.assign(data, { escalationNote: note, assigneeId: null, claimedAt: null, waitingSince: null });
  }
  if (to === "appointment_scheduled") {
    const kind = input.appointmentKind;
    const at = input.appointmentAt ? new Date(input.appointmentAt) : null;
    // from yesterday (a late entry) to two years ahead: anything else is a typo or garbage that PostgreSQL may not even hold (audit B-5)
    const inWindow = at !== null && at.getTime() >= Date.now() - 86_400_000 && at.getTime() <= Date.now() + 730 * 86_400_000;
    if ((kind !== "office" && kind !== "onsite") || !inWindow) throw new ConflictException("APPOINTMENT_DETAILS_REQUIRED");
    Object.assign(data, { appointmentKind: kind, appointmentAt: at, appointmentNote: note, waitingSince: null });
  }
  if (to === "resolved" || to === "cancelled") {
    if (!note) throw new ConflictException("NOTE_REQUIRED");
    Object.assign(data, { closingNote: note, closedAt: new Date(), waitingSince: null });
  }
  const where: Prisma.ServiceRequestWhereInput = actor.kind === "technician" ? { assigneeId: actor.id } : {};
  return apply(id, r.status, where, data, actor.id, to, note, `request.${to}`);
}
