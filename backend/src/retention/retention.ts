import { lstat, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { balanceOf, lockUser } from "../credits/ledger.js";
import { jobMoneyOpen, releaseLiveQuotes } from "../jobs/jobs.js";
import { workMoneyOpen } from "../wallet/wallet.js";
import { writeAudit } from "../audit/audit.js";
import { eraseApplication } from "../applications/account.js";
import type { ApplicationStatus } from "../generated/prisma/enums.js";
import { removeStoredFile, STORED_NAME_RE } from "../applications/applicant.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { OPEN } from "../requests/rules.js";
import { tellMoved } from "../staff-messages/notify.js";

/** C-19: applications that still have something to clean up (a live document, or an open change request / one with a stored file); the daily jobs skip the rest. */
const hasWork = Prisma.sql`(EXISTS (SELECT 1 FROM technician_document d WHERE d."userId" = a."userId" AND d."deletedAt" IS NULL)
  OR EXISTS (SELECT 1 FROM change_request c WHERE c."userId" = a."userId" AND (c.status = 'open' OR c."storedName" IS NOT NULL)))`;

/**
 * A-18: documents of rejected/withdrawn applications are deleted 90 days after the decision;
 * documents of revoked technicians 12 months after they left. Rows stay (deletedAt set) for the audit trail.
 */
export async function runRetention(now = new Date()): Promise<number> {
  const day = 86_400_000;
  const rejectedBefore = new Date(now.getTime() - config.retentionDaysRejected * day);
  const leftBefore = new Date(now.getTime() - config.retentionDaysAfterLeaving * day);
  const due = await prisma.$queryRaw<{ userId: string; status: string }[]>`
    SELECT a."userId", a.status::text AS status FROM technician_application a
    WHERE ((a.status::text IN ('rejected', 'withdrawn') AND a."decidedAt" <= ${rejectedBefore})
        OR (a.status::text = 'revoked' AND a."decidedAt" <= ${leftBefore}))
      AND ${hasWork}`;
  let deleted = 0;
  for (const app of due) deleted += await deleteApplicantFiles(app.userId, app.status, now);
  return deleted;
}

/** Deletes one user's documents (files removed, rows kept with deletedAt) and closes their open change requests with the file. */
async function deleteApplicantFiles(userId: string, status: string, now: Date): Promise<number> {
  let deleted = 0;
  const docs = await prisma.technicianDocument.findMany({ where: { userId, deletedAt: null } });
  for (const doc of docs) {
    await prisma.technicianDocument.update({ where: { id: doc.id }, data: { deletedAt: now } });
    // The row is already marked; a file that cannot be removed now is picked up by sweepOrphanFiles (audit F-06).
    await removeStoredFile(doc.storedName).catch((e) => console.error(`Retention: file of document ${doc.id} not removed:`, e instanceof Error ? e.message : "error"));
    await writeAudit({ action: "document.deleted", actorId: null, target: doc.id, details: { type: doc.type, by: "retention", status } });
    deleted++;
  }
  // Spec §9: change-request files follow the document retention; a still-open request is closed with its file.
  for (const cr of await prisma.changeRequest.findMany({ where: { userId, status: "open" } })) {
    const { count } = await prisma.changeRequest.updateMany({ where: { id: cr.id, status: "open" },
      data: { status: "withdrawn", reason: "retention", decidedAt: now, storedName: null } });
    if (count !== 1) continue;
    if (cr.storedName) await removeStoredFile(cr.storedName).catch((e) => console.error(`Retention: file of change request ${cr.id} not removed:`, e instanceof Error ? e.message : "error"));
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
  const due = await prisma.$queryRaw<{ userId: string; status: string }[]>`
    SELECT a."userId", a.status::text AS status FROM technician_application a
    WHERE a.status::text IN ('draft', 'contact_unverified', 'info_requested') AND a."updatedAt" <= ${before} AND ${hasWork}`;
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
  // price rows before request rows, the one lock order (releaseHeldWork, a customer accepting a price)
  await tx.$queryRaw`SELECT q.id FROM quote q JOIN service_request r ON r.id = q."requestId" WHERE r."customerId" = ${customerId} AND q.status IN ('asked', 'sent', 'accepted') ORDER BY q.id FOR UPDATE OF q`;
  for (const r of await tx.serviceRequest.findMany({ where: { customerId, status: { in: OPEN } }, orderBy: { assigneeId: "asc" } })) { // two customers leaving at once free their technicians in the same order
    const { count } = await tx.serviceRequest.updateMany({ where: { id: r.id, status: r.status }, data: { status: "cancelled", closedAt: now, urgentUntil: null } });
    if (count !== 1) continue;
    await releaseLiveQuotes(tx, r.id, ["job", "visit_fee", "urgent_fee"]);
    await tx.requestEvent.create({ data: { requestId: r.id, fromStatus: r.status, toStatus: "cancelled", note: "customer_deleted" } });
    await tx.auditLog.create({ data: { action: "request.cancelled", target: r.id, details: { from: r.status, to: "cancelled", by } } });
    await tellMoved(tx, r, { ...r, status: "cancelled" }, customerId, true);
    n++;
  }
  return n;
}

/** Expired sessions and verification codes are removed. */
export async function pruneExpiredAuth(now = new Date()): Promise<{ sessions: number; verifications: number }> {
  const [s, v] = await Promise.all([
    prisma.session.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.verification.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.signInTry.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.accountRecovery.deleteMany({ where: { expiresAt: { lt: now } } }), // the audit log keeps who gave it and why
  ]);
  return { sessions: s.count, verifications: v.count };
}

/** One request's personal fields (name, mobile, address, free text, event notes) are erased; code, type, status and dates stay. */
export async function erasePersonalData(tx: Prisma.TransactionClient, id: string, now: Date, by: "retention" | "customer") {
  await tx.serviceRequest.update({ where: { id }, data: {
    customerName: null, customerPhone: null, address: null, locationLat: null, locationLng: null, description: "", publicNote: null, closingNote: null,
    escalationNote: null, appointmentNote: null, handoverText: null, handoverNote: null, choiceNote: null, neighbourhood: null, personalDataErasedAt: now } });
  await tx.requestEvent.updateMany({ where: { requestId: id }, data: { note: null } });
  await tx.auditLog.create({ data: { action: "request.personal_data_erased", target: id, details: { by } } });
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
  for (const { id } of due) await prisma.$transaction((tx) => erasePersonalData(tx, id, now, "retention"));
  return due.length;
}

/**
 * Part B: a customer account with no activity (sign-in or request) for 12 months is deleted.
 * Profile, devices and sessions cascade; requests keep their own retention (eraseOldRequests) with customerId set to null.
 */
/** A customer who still has credit or an open cash-out is not erased for inactivity. */
async function holdsMoney(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
  if (await tx.cashout.count({ where: { userId, status: { in: ["requested", "prepared", "approved"] } } })) return true;
  if (await jobMoneyOpen(tx, userId) || await workMoneyOpen(tx, userId)) return true;
  return (await balanceOf(userId, tx)).available > 0;
}
/** Money rows outlive the account (userId → NULL); the bank account and holder name go with it. */
export async function blankCashoutDetails(tx: Prisma.TransactionClient, userId: string) {
  await tx.cashout.updateMany({ where: { userId }, data: { sheba: "", holderName: "" } });
  await tx.subscription.updateMany({ where: { userId }, data: { devices: [] } }); // plan months keep their money facts, not the computer IDs
}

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
        if (await holdsMoney(tx, id)) return false; // kept until their credit expires and cash-outs end (money design §10)
        await cancelOpenRequestsOf(tx, id, "retention", now);
        await blankCashoutDetails(tx, id);
        // The account is gone, so its requests' personal data goes with it (as when a customer deletes themselves).
        for (const r of await tx.serviceRequest.findMany({ where: { customerId: id, personalDataErasedAt: null }, select: { id: true } })) await erasePersonalData(tx, r.id, now, "retention");
        const files = await eraseApplication(tx, id);
        await tx.user.delete({ where: { id } });
        await tx.auditLog.create({ data: { action: "customer.deleted", target: id, details: { by: "retention" } } });
        return files;
      });
      if (!gone) continue;
      for (const f of gone) await removeStoredFile(f).catch(() => undefined); // a leftover is swept by sweepOrphanFiles
      erased++;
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

/**
 * Stored files that no live row points to (insert failed, or a removal failed earlier) are deleted when older than 24 h.
 * Only plain files directly inside the storage folder whose name is one we generate; anything else (.gitkeep, notes), symlinks and folders are left alone (audit F-06).
 */
export async function sweepOrphanFiles(now = new Date()): Promise<number> {
  const live = new Set([
    ...(await prisma.technicianDocument.findMany({ where: { deletedAt: null }, select: { storedName: true } })).map((d) => d.storedName),
    ...(await prisma.changeRequest.findMany({ where: { storedName: { not: null } }, select: { storedName: true } })).map((c) => c.storedName as string),
  ]);
  let entries;
  try { entries = await readdir(config.storageDir, { withFileTypes: true }); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
  let removed = 0;
  for (const e of entries) {
    if (!e.isFile() || !STORED_NAME_RE.test(e.name) || live.has(e.name)) continue; // isFile() is false for symlinks
    const path = join(config.storageDir, e.name);
    const st = await lstat(path).catch(() => null);
    if (!st?.isFile() || now.getTime() - st.mtimeMs < 86_400_000) continue;
    await unlink(path).then(() => removed++, () => undefined);
  }
  if (removed) console.log(`Retention: ${removed} stored file(s) without a row removed.`);
  return removed;
}

/** `details` of an audit row is emptied 12 months after it was written (names, old/new values); the row stays. The audit_log trigger accepts exactly this update. */
export async function eraseOldAuditDetails(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - config.auditDetailsRetentionDays * 86_400_000);
  return prisma.$executeRaw`UPDATE "audit_log" SET details = '{}'::jsonb WHERE details <> '{}'::jsonb AND "createdAt" <= ${before}`;
}

/**
 * Applications in rejected, withdrawn or contact_unverified, 90 days after their last change: application, profile, notes, declarations and documents
 * (rows and files) are removed (never of someone who was once approved); the audit row keeps only the id and status (audit F-13). A customer keeps the account, the sign-ins
 * and everything else. An old applicant account (role technician, from the former sign-up) goes with it, or stays as a customer if it has credits, payments or requests.
 */
export async function eraseStaleApplicants(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - config.retentionDaysAbandoned * 86_400_000);
  const due = await prisma.$queryRaw<{ userId: string; status: string; role: string | null }[]>`
    SELECT a."userId", a.status::text AS status, u.role FROM technician_application a JOIN "user" u ON u.id = a."userId"
    WHERE a.status::text IN ('rejected', 'withdrawn', 'contact_unverified') AND a."updatedAt" <= ${before} AND u.role IS DISTINCT FROM 'admin'
      AND NOT EXISTS (SELECT 1 FROM audit_log l WHERE l.action = 'application.approved' AND l.target = a."userId")`; // never approved: the application has no approval date, the audit row is the record
  let erased = 0;
  for (const { userId, status, role } of due) {
    try {
      const files = await prisma.$transaction(async (tx) => {
        await lockUser(tx, userId); // a purchase or request made at this moment is seen, or waits and fails
        // started again since the list was read: nothing is removed
        if (!await tx.technicianApplication.count({ where: { userId, status: status as ApplicationStatus, updatedAt: { lte: before } } })) return null;
        const names = await eraseApplication(tx, userId);
        const customer = role === "customer" || await tx.creditLot.count({ where: { userId } }) + await tx.payment.count({ where: { userId } }) + await tx.serviceRequest.count({ where: { customerId: userId } }) > 0;
        if (role !== "customer" && customer) {
          await tx.session.deleteMany({ where: { userId } });
          await tx.customerProfile.createMany({ data: { userId }, skipDuplicates: true });
          await tx.user.update({ where: { id: userId }, data: { role: "customer" } });
        } else if (!customer) await tx.user.delete({ where: { id: userId } }); // sessions, accounts and leave requests cascade
        await tx.auditLog.create({ data: { action: "applicant.erased", target: userId, details: { by: "retention", status, ...(customer ? { kept: "customer" } : {}) } } });
        return names;
      });
      if (!files) continue;
      for (const f of files) await removeStoredFile(f).catch(() => undefined); // a leftover is swept by sweepOrphanFiles
      erased++;
    } catch (e) { console.error(`Retention: applicant ${userId} not erased:`, e instanceof Error ? e.message : "error"); }
  }
  return erased;
}

/** Messages to workers are only of use while the work is fresh. */
export async function eraseOldStaffMessages(now = new Date()): Promise<number> {
  return (await prisma.staffMessage.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 30 * 86_400_000) } } })).count;
}

/** Guide questions saved with the visitor's permission go after 12 months. */
export async function eraseOldGuideQuestions(now = new Date()): Promise<number> {
  return (await prisma.guideQuestion.deleteMany({ where: { day: { lt: new Date(now.getTime() - config.guideQuestionRetentionDays * 86_400_000) } } })).count;
}

/** The chat between the office and the technicians: 12 months. */
export async function eraseOldTeamMessages(now = new Date()): Promise<number> {
  return (await prisma.teamMessage.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - config.teamMessageRetentionDays * 86_400_000) } } })).count;
}
