import { createHash } from "node:crypto";
import { APIError } from "better-auth/api";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";

/**
 * At most `customerCodesPerNumberPerHour` sign-in codes per mobile. Each send is one audit row keyed by a
 * hash of the number, so the append-only log never holds the number itself.
 */
export async function checkCodeLimit(phone: string): Promise<void> {
  if (!config.authRateLimit) return;
  const target = createHash("sha256").update(config.authSecret + phone).digest("hex");
  const since = new Date(Date.now() - 3600_000);
  // shortcut: count-then-insert can exceed the limit slightly under parallel sends; bounded by the per-IP limit, move to a DB-side counter when real SMS exists.
  const sent = await prisma.auditLog.count({ where: { action: "customer.code_sent", target, createdAt: { gte: since } } });
  if (sent >= config.customerCodesPerNumberPerHour) throw new APIError("TOO_MANY_REQUESTS", { message: "TOO_MANY_CODES" });
  await writeAudit({ action: "customer.code_sent", target });
}
