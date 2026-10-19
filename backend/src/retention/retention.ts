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
  }
  return deleted;
}
