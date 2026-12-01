import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { removeStoredFile } from "../applications/applicant.service.js";
import type { Prisma } from "../generated/prisma/client.js";
import { OPEN } from "../requests/rules.js";

/** C-19: users who still have a live document; the daily jobs skip everyone else instead of re-reading them forever. */
const usersWithLiveDocuments = async () =>
  (await prisma.technicianDocument.findMany({ where: { deletedAt: null }, select: { userId: true }, distinct: ["userId"] })).map((d) => d.userId);

/**
 * A-18: documents of rejected/withdrawn applications are deleted 90 days after the decision;
 * documents of revoked technicians 12 months after they left. Rows stay (deletedAt set) for the audit trail.
 */
export async function runRetention(now = new Date()): Promise<number> {
  const day = 86_400_000;
  const due = await prisma.technicianApplication.findMany({
    where: {
      userId: { in: await usersWithLiveDocuments() },
      OR: [
        { status: { in: ["rejected", "withdrawn"] }, decidedAt: { lte: new Date(now.getTime() - config.retentionDaysRejected * day) } },
        { status: "revoked", decidedAt: { lte: new Date(now.getTime() - config.retentionDaysAfterLeaving * day) } },
      ],
    },
    select: { userId: true, status: true },
  });
  let deleted = 0;
  for (const app of due) deleted += await deleteApplicantFiles(app.userId, app.status, now);
  return deleted;
}

/** Deletes one user's documents (files removed, rows kept with deletedAt) and closes their open change requests with the file. */
async function deleteApplicantFiles(userId: string, status: string, now: Date): Promise<number> {
  let deleted = 0;
  const docs = await prisma.technicianDocument.findMany({ where: { userId, deletedAt: null } });
  for (const doc of docs) {
    await removeStoredFile(doc.storedName);
    await prisma.technicianDocument.update({ where: { id: doc.id }, data: { deletedAt: now } });
    await writeAudit({ action: "document.deleted", actorId: null, target: doc.id, details: { type: doc.type, by: "retention", status } });
    deleted++;
  }
  // Spec §9: change-request files follow the document retention; a still-open request is closed with its file.
  for (const cr of await prisma.changeRequest.findMany({ where: { userId, status: "open" } })) {
    const { count } = await prisma.changeRequest.updateMany({ where: { id: cr.id, status: "open" },
      data: { status: "withdrawn", reason: "retention", decidedAt: now, storedName: null } });
    if (count !== 1) continue;
    if (cr.storedName) await removeStoredFile(cr.storedName);
    await writeAudit({ action: "change_request.withdrawn", actorId: null, target: cr.id, details: { subject: cr.subject, by: "retention" } });
  }
  return deleted;
}

/**
 * Documents of an abandoned application (draft, contact_unverified, info_requested) go after 90 days without
 * change: the latest of the application's updatedAt and its documents' createdAt. The account stays.
 */
export async function eraseAbandonedApplications(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - config.retentionDaysAbandoned * 86_400_000);
  const due = await prisma.technicianApplication.findMany({
    where: { status: { in: ["draft", "contact_unverified", "info_requested"] }, updatedAt: { lte: before }, userId: { in: await usersWithLiveDocuments() } },
    select: { userId: true, status: true },
  });
  let deleted = 0;
  for (const app of due) {
    if (await prisma.technicianDocument.findFirst({ where: { userId: app.userId, createdAt: { gt: before } }, select: { id: true } })) continue;
    deleted += await deleteApplicantFiles(app.userId, app.status, now);
  }
  return deleted;
}

/**
 * Inside the caller's transaction: every open request of the customer becomes cancelled (closedAt, event, audit),
 * so the 12-month erasure applies and a technician's single active slot is freed.
 */
export async function cancelOpenRequestsOf(tx: Prisma.TransactionClient, customerId: string, by: "customer" | "retention", now: Date): Promise<number> {
  let n = 0;
  for (const r of await tx.serviceRequest.findMany({ where: { customerId, status: { in: OPEN } }, select: { id: true, status: true } })) {
    const { count } = await tx.serviceRequest.updateMany({ where: { id: r.id, status: r.status }, data: { status: "cancelled", closedAt: now } });
    if (count !== 1) continue;
    await tx.requestEvent.create({ data: { requestId: r.id, fromStatus: r.status, toStatus: "cancelled", note: "customer_deleted" } });
    await tx.auditLog.create({ data: { action: "request.cancelled", target: r.id, details: { from: r.status, to: "cancelled", by } } });
    n++;
  }
  return n;
}

/** Expired sessions and verification codes are removed. */
export async function pruneExpiredAuth(now = new Date()): Promise<{ sessions: number; verifications: number }> {
  const [s, v] = await Promise.all([
    prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.verification.deleteMany({ where: { expiresAt: { lt: now } } }),
  ]);
  return { sessions: s.count, verifications: v.count };
}

/**
 * Owner decision 2026-10-20: a customer's name, mobile, address and free text are erased 12 months after the
 * request is resolved or cancelled. The code, type, status and dates stay for the records.
 */
export async function eraseOldRequests(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - config.requestRetentionDays * 86_400_000);
  const due = await prisma.serviceRequest.findMany({
    where: { status: { in: ["resolved", "cancelled"] }, closedAt: { lte: before }, personalDataErasedAt: null }, select: { id: true },
  });
  for (const { id } of due) {
    await prisma.$transaction([
      prisma.serviceRequest.update({ where: { id }, data: {
        customerName: null, customerPhone: null, address: null, description: "", publicNote: null, closingNote: null,
        escalationNote: null, appointmentNote: null, personalDataErasedAt: now } }),
      prisma.requestEvent.updateMany({ where: { requestId: id }, data: { note: null } }),
      prisma.auditLog.create({ data: { action: "request.personal_data_erased", target: id, details: { by: "retention" } } }),
    ]);
  }
  return due.length;
}

/**
 * Part B: a customer account with no activity (sign-in or request) for 12 months is deleted.
 * Profile, devices and sessions cascade; requests keep their own retention (eraseOldRequests) with customerId set to null.
 */
export async function eraseInactiveCustomers(now = new Date(), afterLookup?: () => Promise<void>): Promise<number> {
  const before = new Date(now.getTime() - config.customerRetentionDays * 86_400_000);
  const due = await prisma.user.findMany({ where: { role: "customer", customerProfile: { lastActiveAt: { lte: before } } }, select: { id: true } });
  await afterLookup?.(); // test hook: simulates activity between lookup and delete
  let erased = 0;
  for (const { id } of due) {
    try {
      const gone = await prisma.$transaction(async (tx) => {
        // lock the profile row and re-check: a customer active since the lookup is kept
        const still = await tx.$queryRaw<{ userId: string }[]>`SELECT "userId" FROM "customer_profile" WHERE "userId" = ${id} AND "lastActiveAt" <= ${before} FOR UPDATE`;
        if (still.length === 0) return false;
        await cancelOpenRequestsOf(tx, id, "retention", now);
        await tx.user.delete({ where: { id } });
        await tx.auditLog.create({ data: { action: "customer.deleted", target: id, details: { by: "retention" } } });
        return true;
      });
      if (gone) erased++;
    } catch (e) { console.error(`Retention: customer ${id} not deleted:`, e instanceof Error ? e.message : "error"); } // the rest still go
  }
  return erased;
}

/**
 * The IP of an audit row is cleared 6 months after the row was written; the row stays.
 * The audit_log trigger accepts exactly this update (ip: value -> NULL, nothing else).
 */
export async function eraseOldAuditIps(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - config.auditIpRetentionDays * 86_400_000);
  return prisma.$executeRaw`UPDATE "audit_log" SET ip = NULL WHERE ip IS NOT NULL AND "createdAt" <= ${before}`;
}
