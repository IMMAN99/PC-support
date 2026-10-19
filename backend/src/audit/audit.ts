import { prisma } from "../prisma.js";

export interface AuditEntry {
  action: string;
  actorId?: string | null;
  target?: string | null;
  details?: Record<string, unknown>;
  ip?: string | null;
}

/** Append-only: the table rejects UPDATE and DELETE at the database level (migration trigger). */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  await prisma.auditLog.create({
    data: {
      action: entry.action,
      actorId: entry.actorId ?? null,
      target: entry.target ?? null,
      details: (entry.details ?? {}) as object,
      ip: entry.ip ?? null,
    },
  });
}
