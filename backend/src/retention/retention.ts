import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { removeStoredFile } from "../applications/applicant.service.js";

/**
 * A-18: documents of rejected/withdrawn applications are deleted 90 days after the decision;
 * documents of revoked technicians 12 months after they left. Rows stay (deletedAt set) for the audit trail.
 */
export async function runRetention(now = new Date()): Promise<number> {
  const day = 86_400_000;
  const due = await prisma.technicianApplication.findMany({
    where: {
      OR: [
        { status: { in: ["rejected", "withdrawn"] }, decidedAt: { lte: new Date(now.getTime() - config.retentionDaysRejected * day) } },
        { status: "revoked", decidedAt: { lte: new Date(now.getTime() - config.retentionDaysAfterLeaving * day) } },
      ],
    },
    select: { userId: true, status: true },
  });
  let deleted = 0;
  for (const app of due) {
    const docs = await prisma.technicianDocument.findMany({ where: { userId: app.userId, deletedAt: null } });
    for (const doc of docs) {
      await removeStoredFile(doc.storedName);
      await prisma.technicianDocument.update({ where: { id: doc.id }, data: { deletedAt: now } });
      await writeAudit({ action: "document.deleted", actorId: null, target: doc.id, details: { type: doc.type, by: "retention", status: app.status } });
      deleted++;
    }
    // Spec §9: change-request files follow the document retention; a still-open request is closed with its file.
    for (const cr of await prisma.changeRequest.findMany({ where: { userId: app.userId, status: "open" } })) {
      const { count } = await prisma.changeRequest.updateMany({ where: { id: cr.id, status: "open" },
        data: { status: "withdrawn", reason: "retention", decidedAt: now, storedName: null } });
      if (count !== 1) continue;
      if (cr.storedName) await removeStoredFile(cr.storedName);
      await writeAudit({ action: "change_request.withdrawn", actorId: null, target: cr.id, details: { subject: cr.subject, by: "retention" } });
    }
  }
  return deleted;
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
export async function eraseInactiveCustomers(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() - config.customerRetentionDays * 86_400_000);
  const due = await prisma.user.findMany({ where: { role: "customer", customerProfile: { lastActiveAt: { lte: before } } }, select: { id: true } });
  let erased = 0;
  for (const { id } of due) {
    try {
      await prisma.$transaction([
        prisma.user.delete({ where: { id } }),
        prisma.auditLog.create({ data: { action: "customer.deleted", target: id, details: { by: "retention" } } }),
      ]);
      erased++;
    } catch { /* e.g. the customer deleted themselves meanwhile; the rest still go */ }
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
