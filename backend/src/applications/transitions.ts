import { ConflictException, NotFoundException } from "@nestjs/common";
import type { ApplicationStatus } from "../generated/prisma/enums.js";
import { lockOfficeDays } from "../reservations/closing.js";
import { tehranIso } from "../reservations/office-days.js";
import { prisma } from "../prisma.js";
import { config } from "../config.js";
import type { Prisma } from "../generated/prisma/client.js";
import { backToQueue } from "../requests/moves.js";
import { keepResetWay } from "../auth/reset-way.js";
import { missingInAccount } from "./account.js";
import { holders, notify, tellMoved } from "../staff-messages/notify.js";

export type ActorKind = "applicant" | "admin" | "system";
export interface Actor { kind: ActorKind; id: string | null }

/** The only allowed status moves (S3 preview §2). Anything else is refused with 409. */
export const MOVES: ReadonlyArray<{ from: ApplicationStatus; to: ApplicationStatus; by: ActorKind }> = [
  { from: "contact_unverified", to: "draft", by: "system" },
  { from: "draft", to: "submitted", by: "applicant" },
  { from: "submitted", to: "under_review", by: "admin" },
  { from: "submitted", to: "withdrawn", by: "applicant" },
  { from: "under_review", to: "approved", by: "admin" },
  { from: "under_review", to: "rejected", by: "admin" },
  { from: "under_review", to: "info_requested", by: "admin" },
  { from: "info_requested", to: "submitted", by: "applicant" },
  { from: "info_requested", to: "withdrawn", by: "applicant" },
  { from: "approved", to: "suspended", by: "admin" },
  { from: "approved", to: "revoked", by: "admin" },
  { from: "suspended", to: "approved", by: "admin" },
  { from: "suspended", to: "revoked", by: "admin" },
  { from: "rejected", to: "draft", by: "applicant" },
  { from: "withdrawn", to: "draft", by: "applicant" },
];

export interface MoveExtra {
  reason?: string;
  requestedItems?: string[];
  requestMessage?: string;
  /** Pin the starting status (e.g. "reinstate" only from suspended, "approve" only from under_review). */
  onlyFrom?: ApplicationStatus;
}

/** Not approved any more: their open work returns to the queue (same move + event + audit as an admin unassign) and their sessions end. */
export async function releaseHeldWork(tx: Prisma.TransactionClient, userId: string, adminId: string | null, to: string, who = "technician") {
  await lockOfficeDays(tx); // a closing that is just being saved marks its reservations first, so none of them is lost here
  const held = await tx.serviceRequest.findMany({ where: { assigneeId: userId, status: { in: ["assigned", "in_progress", "waiting_customer", "appointment_scheduled"] } } });
  // price rows before request rows, the same lock order as a customer accepting a price; all of them first, as each release then takes the customer's lock
  await tx.$queryRaw`SELECT id FROM quote WHERE "requestId" = ANY(${held.map((r) => r.id)}) AND status IN ('asked', 'sent', 'accepted') ORDER BY id FOR UPDATE`;
  for (const r of held) {
    const res = await tx.serviceRequest.updateMany({ where: { id: r.id, status: r.status, assigneeId: userId },
      data: { status: "new", assigneeId: null, claimedAt: null, waitingSince: null, appointmentKind: null, appointmentAt: null, appointmentNote: null, homeOfferedAt: null,
        // a time that was waiting for a call because the office is closed stays on customer service's list: nobody has told the customer
        ...(r.closureAt && r.appointmentAt ? { closureAt: null, lostDay: new Date(tehranIso(r.appointmentAt)), lostSmsFailed: true } : {}) } });
    if (res.count !== 1) continue; // moved by someone else meanwhile
    await backToQueue(tx, r, adminId);
    await tx.requestEvent.create({ data: { requestId: r.id, actorId: adminId, fromStatus: r.status, toStatus: "new", note: `${who} ${to}; returned to queue` } });
    await tx.auditLog.create({ data: { action: "request.unassigned", actorId: adminId, target: r.id, details: { from: r.status, to: "new", reason: `${who}_${to}` } } });
    await tellMoved(tx, { ...r, assigneeId: null }, await tx.serviceRequest.findUniqueOrThrow({ where: { id: r.id } }), adminId); // not to the one who was stopped
    if (r.closureAt && r.appointmentAt) await notify(tx, "lost_sms_failed", r.id, await holders(tx, "reservations.handle"), { by: adminId, code: r.code });
  }
  await tx.session.deleteMany({ where: { userId } });
}

/** Moves one application. Atomic: the update only matches the status we checked, so a concurrent move gets 409. */
export async function moveApplication(applicationId: string, to: ApplicationStatus, actor: Actor, extra: MoveExtra = {}) {
  const app = await prisma.technicianApplication.findUnique({ where: { id: applicationId } });
  if (!app) throw new NotFoundException("APPLICATION_NOT_FOUND");
  if ((extra.onlyFrom && app.status !== extra.onlyFrom) || !MOVES.some((m) => m.from === app.status && m.to === to && m.by === actor.kind)) {
    throw new ConflictException(`MOVE_NOT_ALLOWED:${app.status}->${to}`);
  }
  const now = new Date();
  if (app.status === "rejected" && to === "draft") {
    const allowedAt = new Date((app.decidedAt ?? now).getTime() + config.reapplyAfterDays * 86_400_000);
    if (now < allowedAt) throw new ConflictException(`REAPPLY_AFTER:${allowedAt.toISOString()}`);
  }

  const data: Record<string, unknown> = { status: to };
  if (to === "submitted") Object.assign(data, { submittedAt: now, requestedItems: [], requestMessage: null });
  if (["approved", "rejected", "revoked", "withdrawn", "suspended"].includes(to)) {
    Object.assign(data, { decidedAt: now, decidedById: actor.kind === "admin" ? actor.id : null, decisionReason: extra.reason ?? null });
  }
  if (to === "info_requested") Object.assign(data, { requestedItems: extra.requestedItems ?? [], requestMessage: extra.requestMessage ?? null });
  if (to === "draft" && app.status !== "contact_unverified") {
    Object.assign(data, { decidedAt: null, decidedById: null, decisionReason: null, submittedAt: null });
  }

  return prisma.$transaction(async (tx) => {
    // becoming office staff at this moment (admin/staff-account.ts): this waits for it
    if (to === "submitted" && (await tx.$queryRaw<{ role: string }[]>`SELECT role FROM "user" WHERE id = ${app.userId} FOR SHARE`)[0]?.role === "admin") throw new ConflictException("STAFF_ACCOUNT");
    const res = await tx.technicianApplication.updateMany({ where: { id: app.id, status: app.status }, data });
    if (res.count !== 1) throw new ConflictException("STATUS_CHANGED");
    if (to === "approved" && app.status === "under_review") { // the only place that makes a technician
      const missing = await missingInAccount(app.userId, tx);
      if (missing.length) throw new ConflictException({ message: "ACCOUNT_INCOMPLETE", missing });
      // somebody who became office staff meanwhile keeps that account
      if (!(await tx.user.updateMany({ where: { id: app.userId, role: { in: ["customer", "technician"] } }, data: { role: "technician" } })).count) throw new ConflictException("STAFF_ACCOUNT");
      await keepResetWay(tx, app.userId);
      await tx.session.deleteMany({ where: { userId: app.userId } }); // the same sign-in may be open on the website, and a technician's must never be there
      await tx.signInTry.deleteMany({ where: { userId: app.userId } });
    }
    if (to === "suspended" || to === "revoked") await releaseHeldWork(tx, app.userId, actor.id, to);
    await tx.auditLog.create({
      data: {
        action: `application.${to}`,
        actorId: actor.id,
        target: app.userId,
        details: { from: app.status, to, by: actor.kind, ...(extra.reason ? { reason: extra.reason } : {}),
                   ...(extra.requestedItems ? { requestedItems: extra.requestedItems } : {}) },
      },
    });
    return tx.technicianApplication.findUniqueOrThrow({ where: { id: app.id } });
  });
}

/** Called after a user row changes: once email and mobile are both verified, the application becomes a draft. */
export async function promoteWhenContactVerified(userId: string) {
  const app = await prisma.technicianApplication.findUnique({ where: { userId } });
  if (app?.status === "contact_unverified") {
    await moveApplication(app.id, "draft", { kind: "system", id: null }).catch((e) => {
      if (!(e instanceof ConflictException)) throw e; // already moved by a parallel update
    });
  }
}
