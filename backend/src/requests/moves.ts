import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { RequestStatus } from "../generated/prisma/enums.js";
import { Prisma } from "../generated/prisma/client.js";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { workingAdmins } from "../technicians/tech-work.js";
import { debtLimitInTx } from "../wallet/wallet.js";
import { holdToldVisitFee, releaseLiveQuotes } from "../jobs/jobs.js";
import { sendVisitBooked } from "../messaging/messaging.js";
import { closedDays, lockOfficeDays } from "../reservations/closing.js";
import { isClosedAt } from "../reservations/office-days.js";
import { tellMoved } from "../staff-messages/notify.js";
import { refundUrgent, restartUrgent, settleUrgentOnClaim } from "../jobs/urgent.js";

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

export interface MoveInput { note?: string; publicNote?: string; appointmentKind?: string; appointmentAt?: string;
  /** Staff only, with a cancel: the customer asked for it, so an answered urgent request keeps its fee. */
  byCustomer?: boolean;
  /** A home visit: the cost (credits) the customer was told and accepted. */
  visitCostTold?: number }

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** One atomic update guarded by the expected status (and assignee); history + audit in the same transaction. */
type Tx = Prisma.TransactionClient;
interface ApplyOpts { before?: (tx: Tx) => Promise<void>; details?: Prisma.InputJsonObject }

async function step(tx: Tx, id: string, from: RequestStatus, where: Prisma.ServiceRequestWhereInput, data: Prisma.ServiceRequestUpdateManyMutationInput,
                    actorId: string | null, to: RequestStatus, note: string | null, action: string, details?: Prisma.InputJsonObject) {
  const res = await tx.serviceRequest.updateMany({ where: { id, status: from, ...where }, data: { ...data, status: to } });
  if (res.count !== 1) throw new ConflictException("STATUS_CHANGED");
  await tx.requestEvent.create({ data: { requestId: id, actorId, fromStatus: from, toStatus: to, note } });
  await tx.auditLog.create({ data: { action, actorId, target: id, details: details ?? { from, to } } });
}

async function apply(id: string, from: RequestStatus, where: Prisma.ServiceRequestWhereInput, data: Prisma.ServiceRequestUpdateManyMutationInput,
                     actorId: string | null, to: RequestStatus, note: string | null, action: string, opts: ApplyOpts = {}) {
  try {
    return await prisma.$transaction(async (tx) => {
      const was = await tx.serviceRequest.findUniqueOrThrow({ where: { id } }); // `where` and `from` below refuse the change if it is another one by now
      await opts.before?.(tx);
      await step(tx, id, from, where, data, actorId, to, note, action, opts.details);
      const now = await tx.serviceRequest.findUniqueOrThrow({ where: { id } });
      await tellMoved(tx, was, now, actorId);
      return now;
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
    actor.id, "assigned", null, "request.claimed", { before: async (tx) => { await settleUrgentOnClaim(tx, id, actor.id); await debtLimitInTx(tx, actor.id); } }).catch((e) => {
      if (e instanceof ConflictException && (e.message === "STATUS_CHANGED")) throw new ConflictException("ALREADY_TAKEN");
      throw e;
    });
}

export async function adminAssign(id: string, technicianId: string, adminId: string) {
  const r = await load(id);
  if (r.status !== "new" && r.status !== "escalated") throw new ConflictException("NOT_ASSIGNABLE");
  await assertAssignableTarget(r, technicianId);
  return apply(id, r.status, { assigneeId: null }, { assigneeId: technicianId, claimedAt: new Date(), waitingSince: null },
    adminId, "assigned", `assigned by admin`, "request.assigned", { before: async (tx) => { await settleUrgentOnClaim(tx, id, technicianId); await debtLimitInTx(tx, technicianId); } });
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
    actor.id, "new", "released to queue", "request.released", { before: (tx) => backToQueue(tx, r, actor.id) });
}

/** Before a request returns to the queue: an unanswered price is withdrawn; an urgent fee goes back unless work is under way, and the promise restarts if its technician never started. */
export async function backToQueue(tx: Tx, r: { id: string; status: RequestStatus; assigneeId: string | null; visitChoice: string | null }, actorId: string | null) {
  // the cost of a visit that only staff had set goes back too; a visit the customer booked stays booked
  await releaseLiveQuotes(tx, r.id, r.visitChoice === "visit" ? ["job"] : ["job", "visit_fee"]);
  // left unfinished while waiting for the customer: the fee goes back, but nobody is there for a new promise
  if ((r.status === "assigned" || r.status === "waiting_customer") && r.assigneeId) await restartUrgent(tx, r.id, r.assigneeId, actorId, r.status === "assigned");
}

/** Who may be given a request: an approved, unbanned technician (on-site work for in-person) or an admin who does technician work; seniors for escalated. */
async function assertAssignableTarget(r: { status: RequestStatus; type: string; customerId: string | null }, technicianId: string) {
  if (r.customerId === technicianId) throw new ConflictException("OWN_REQUEST");
  const tech = await prisma.user.findUnique({ where: { id: technicianId } });
  const app = await prisma.technicianApplication.findUnique({ where: { userId: technicianId } });
  const okTarget = tech?.role === "admin" ? (await workingAdmins()).includes(technicianId) : tech?.role === "technician" && app?.status === "approved" && !tech.banned;
  if (!tech || !okTarget) throw new ConflictException("NOT_AN_APPROVED_TECHNICIAN");
  if (r.status === "escalated" && !tech.isSenior && tech.role !== "admin") throw new ConflictException("SENIORS_ONLY");
  if (r.type === "onsite" && tech.role !== "admin" && !(await prisma.technicianProfile.findUnique({ where: { userId: technicianId }, select: { onSite: true } }))?.onSite) {
    throw new ConflictException("NOT_ONSITE_TECHNICIAN");
  }
}

/** Minimum time between the starts of two scheduled visits of one technician (owner, 2026-12-16). */
export const VISIT_GAP_MINUTES = 120;

/** Inside a transaction: lock this technician's diary, then refuse a visit that starts within the gap of another of theirs. */
async function assertNoClash(tx: Tx, assigneeId: string, at: Date, exceptId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`visit:${assigneeId}`}))`;
  const gap = VISIT_GAP_MINUTES * 60_000;
  const other = await tx.serviceRequest.findFirst({ select: { id: true }, where: { assigneeId, status: "appointment_scheduled", id: { not: exceptId },
    appointmentAt: { gt: new Date(at.getTime() - gap), lt: new Date(at.getTime() + gap) } } });
  if (other) throw new ConflictException("VISIT_CLASH");
}

/** An office time can't be set while the office is closed; waits for a closing that is just being saved. */
async function assertOfficeOpen(tx: Tx, at: Date) {
  await lockOfficeDays(tx);
  if (isClosedAt(at, await closedDays(tx))) throw new ConflictException("DAY_CLOSED");
}
/** The visit cost follows the kind of the time being set: held for a home visit (once), given back when it became an office time. */
async function costOfTime(tx: Tx, r: Awaited<ReturnType<typeof load>>, kind: string | null, told: unknown, actorId: string): Promise<number> {
  if (kind === "onsite") return holdToldVisitFee(tx, r, told, actorId);
  await releaseLiveQuotes(tx, r.id, ["visit_fee"]);
  return 0;
}
/** After the save: one SMS about the credits that were held. A message that fails doesn't undo the visit. */
const tellHeld = async (phone: string | null, credits: number) => { if (phone && credits) await sendVisitBooked(phone, credits.toLocaleString("fa-IR")).catch(() => false); };

/** A new time ends what a closed day left on the request. */
const TIME_SET = { closureAt: null, lostDay: null, lostSmsFailed: false } as const;

/** From yesterday (a late entry) to two years ahead: anything else is a typo or garbage that PostgreSQL may not even hold (audit B-5). */
function appointmentTime(v: unknown): Date {
  const at = typeof v === "string" && v ? new Date(v) : null;
  if (!at || Number.isNaN(at.getTime()) || at.getTime() < Date.now() - 86_400_000 || at.getTime() > Date.now() + 730 * 86_400_000) {
    throw new ConflictException("APPOINTMENT_DETAILS_REQUIRED");
  }
  return at;
}

/** An in-person request, or REQUEST_NOT_FOUND: a remote id answers as if it did not exist, so these paths can't probe remote requests. */
export async function loadOnsite(id: string) {
  const r = await prisma.serviceRequest.findUnique({ where: { id } });
  if (!r || r.type !== "onsite") throw new NotFoundException("REQUEST_NOT_FOUND");
  return r;
}

const SCHEDULABLE: RequestStatus[] = ["assigned", "in_progress", "waiting_customer", "appointment_scheduled"];

/** City lead sets or moves the visit time of an in-person request that has a technician. */
export async function scheduleVisit(id: string, at: string, note: string | undefined, actorId: string, visitCostTold?: unknown) {
  return setTime(await loadOnsite(id), at, note, actorId, undefined, visitCostTold);
}

/** Customer service sets or moves an office time (reservations design §3): office visits, and remote jobs that ended with an office appointment. */
export async function setOfficeTime(id: string, at: string, actorId: string) {
  const r = await load(id);
  // lostDay: it had an office time that the office cancelled, and is back at work with another technician
  if (!isOfficeVisit(r) && !(r.lostDay && SCHEDULABLE.includes(r.status))) throw new ConflictException("NOT_OFFICE_RESERVATION");
  return setTime(r, at, undefined, actorId, "office");
}
export const isOfficeVisit = (r: { status: RequestStatus; appointmentKind: string | null; visitChoice: string | null }) =>
  r.status === "appointment_scheduled" ? r.appointmentKind === "office" : r.visitChoice === "office" && r.status !== "resolved" && r.status !== "cancelled";

async function setTime(r: Awaited<ReturnType<typeof load>>, at: string, note: string | undefined, actorId: string, set?: "office", told?: unknown) {
  const id = r.id;
  if (!SCHEDULABLE.includes(r.status) || !r.assigneeId) throw new ConflictException("NOT_SCHEDULABLE");
  const when = appointmentTime(at);
  const clean = text(note, 1000);
  const assigneeId = r.assigneeId;
  const kind = set ?? (r.status === "appointment_scheduled" ? r.appointmentKind : r.visitChoice === "visit" ? "onsite" : "office");
  let held = 0;
  const before = async (tx: Tx) => { if (kind === "office") await assertOfficeOpen(tx, when); await assertNoClash(tx, assigneeId, when, id); held = await costOfTime(tx, r, kind, told, actorId); };
  if (r.status === "appointment_scheduled") {
    // guarded on the time it had: a time cancelled or changed meanwhile is not silently written over
    return apply(id, r.status, { assigneeId, appointmentAt: r.appointmentAt }, { ...TIME_SET, appointmentKind: kind, appointmentAt: when, ...(clean ? { appointmentNote: clean } : {}) }, actorId,
      "appointment_scheduled", clean ?? "visit time changed", "request.visit_rescheduled",
      { before, details: { from: r.appointmentAt?.toISOString() ?? null, to: when.toISOString() } });
  }
  const now = await apply(id, r.status, { assigneeId }, { ...TIME_SET, appointmentKind: kind, appointmentAt: when, appointmentNote: clean, waitingSince: null },
    actorId, "appointment_scheduled", clean, "request.appointment_scheduled", { before });
  await tellHeld(now.customerPhone, held);
  return now;
}

/** City lead gives a scheduled visit to another technician; the time stays. */
export async function swapTechnician(id: string, technicianId: string, actorId: string) {
  const r = await loadOnsite(id);
  if (r.status !== "appointment_scheduled" || !r.assigneeId || !r.appointmentAt) throw new ConflictException("NOT_SWAPPABLE");
  if (technicianId === r.assigneeId) throw new ConflictException("SAME_TECHNICIAN");
  await assertAssignableTarget(r, technicianId);
  const at = r.appointmentAt;
  // guard on the time too: a visit moved meanwhile was checked against the old technician's diary only
  return apply(id, r.status, { assigneeId: r.assigneeId, appointmentAt: at }, { assigneeId: technicianId, claimedAt: new Date() }, actorId,
    "appointment_scheduled", "technician changed", "request.technician_swapped",
    { before: async (tx) => { await debtLimitInTx(tx, technicianId); await assertNoClash(tx, technicianId, at, id); await releaseLiveQuotes(tx, id, ["job"]); }, details: { from: r.assigneeId, to: technicianId } });
}

export async function adminUnassign(id: string, adminId: string) {
  const r = await load(id);
  if (!["assigned", "in_progress", "waiting_customer"].includes(r.status)) throw new ConflictException("NOT_ASSIGNED");
  return apply(id, r.status, { assigneeId: r.assigneeId }, { assigneeId: null, claimedAt: null, waitingSince: null }, adminId, "new", "unassigned by admin", "request.unassigned",
    { before: (tx) => backToQueue(tx, r, adminId) });
}

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** `first` runs inside the move's transaction before its own checks; `start` lets a request that is only assigned go through in_progress in that transaction (the job "done" step uses both). */
export async function move(id: string, to: RequestStatus, actor: RequestActor, input: MoveInput, first?: (tx: Tx) => Promise<void>, start = false) {
  const r = await load(id);
  const from: RequestStatus = start && r.status === "assigned" ? "in_progress" : r.status;
  if (actor.kind === "technician" && r.assigneeId !== actor.id) throw new ForbiddenException("NOT_YOUR_REQUEST");
  // Technician-only moves on a request that is not the admin's own: same refusal a technician gets.
  if (actor.kind === "admin" && !REQUEST_MOVES.some((m) => m.to === to && m.by.includes("admin"))) throw new ForbiddenException("NOT_YOUR_REQUEST");
  const rule = REQUEST_MOVES.find((m) => m.to === to && m.from.includes(from) && m.by.includes(actor.kind));
  if (!rule) throw new ConflictException(`MOVE_NOT_ALLOWED:${from}->${to}`);

  if (input.byCustomer !== undefined && (actor.kind !== "admin" || typeof input.byCustomer !== "boolean")) throw new BadRequestException("BY_CUSTOMER_STAFF_ONLY");

  const note = text(input.note, 1000);
  const data: Prisma.ServiceRequestUpdateManyMutationInput = {};
  if (input.publicNote !== undefined) data.publicNote = text(input.publicNote, 500);
  if (to === "waiting_customer") data.waitingSince = new Date();
  if (to === "in_progress") data.waitingSince = null;
  if (to === "escalated") {
    if (!note) throw new ConflictException("NOTE_REQUIRED");
    Object.assign(data, { escalationNote: note, assigneeId: null, claimedAt: null, waitingSince: null });
  }
  let opts: ApplyOpts = {}, held = 0;
  if (to === "appointment_scheduled") {
    const kind = input.appointmentKind;
    if (kind !== "office" && kind !== "onsite") throw new ConflictException("APPOINTMENT_DETAILS_REQUIRED");
    const at = appointmentTime(input.appointmentAt);
    Object.assign(data, { ...TIME_SET, appointmentKind: kind, appointmentAt: at, appointmentNote: note, waitingSince: null });
    const assigneeId = r.assigneeId;
    // no double booking and no closed office, whoever sets the time
    opts = { before: async (tx) => { if (kind === "office") await assertOfficeOpen(tx, at); if (assigneeId) await assertNoClash(tx, assigneeId, at, id); held = await costOfTime(tx, r, kind, input.visitCostTold, actor.id); } };
  }
  if (to === "resolved" || to === "cancelled") {
    if (!note) throw new ConflictException("NOTE_REQUIRED");
    Object.assign(data, { closingNote: note, closedAt: new Date(), waitingSince: null });
  }
  // job money (design §6.2.1): a held price must end through done / not fixed; a hand-over or close gives holds back
  const own = opts.before;
  const money = async (tx: Tx) => {
    if (to === "resolved") {
      if (await tx.quote.count({ where: { requestId: id, kind: "job", status: "accepted" } })) throw new ConflictException("QUOTE_OPEN");
      if (await tx.quote.count({ where: { requestId: id, kind: "visit_fee", status: "accepted" } })) throw new ConflictException("VISIT_FEE_OPEN");
      await tx.quote.updateMany({ where: { requestId: id, kind: "job", status: "sent" }, data: { status: "cancelled" } }); // an unanswered price is withdrawn
    }
    if (to === "cancelled") {
      await tx.serviceRequest.updateMany({ where: { id, urgentUntil: { not: null } }, data: { urgentUntil: null } }); // takes the row before the fee, like the claim and the sweep
      await releaseLiveQuotes(tx, id, ["job", "visit_fee", "urgent_fee"]);
      if (!input.byCustomer) await refundUrgent(tx, id, actor.id);
    }
    if (to === "escalated") {
      await releaseLiveQuotes(tx, id, ["job"]);
      if (r.assigneeId) await restartUrgent(tx, id, r.assigneeId, actor.id); // the fee goes to whoever does the work
    }
  };
  const where: Prisma.ServiceRequestWhereInput = actor.kind === "technician" ? { assigneeId: actor.id } : {};
  opts = { ...opts, before: async (tx) => { await first?.(tx); await own?.(tx); await money(tx);
      if (from !== r.status) await step(tx, id, r.status, where, { waitingSince: null }, actor.id, from, null, `request.${from}`); },
    ...(to === "cancelled" && input.byCustomer ? { details: { from: r.status, to, byCustomer: true } } : {}) };
  const now = await apply(id, from, where, data, actor.id, to, note, `request.${to}`, opts);
  await tellHeld(now.customerPhone, held);
  return now;
}
