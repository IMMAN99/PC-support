import { createHash } from "node:crypto";
import { APIError } from "better-auth/api";
import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";

/**
 * Sign-in codes per mobile: `customerCodeGapSeconds` between codes, `customerCodesPerNumberPerHour` per hour and
 * `customerCodesPerNumberPerDay` per rolling 24 hours (SEC-02). Each send is one audit row keyed by a
 * hash of the number, so the append-only log never holds the number itself.
 */
const hashed = (phone: string) => createHash("sha256").update(config.authSecret + phone).digest("hex");

// shortcut: single process only; the quota row is written after the send, so this set stops parallel sends to one number. Use a DB/Redis lock if the API runs more than one process.
const sending = new Map<string, number>(); // number -> expiry; the expiry frees a number if endSend never runs
export function beginSend(phone: string): void {
  if (!config.authRateLimit) return;
  if ((sending.get(phone) ?? 0) > Date.now()) throw new APIError("TOO_MANY_REQUESTS", { message: "TOO_MANY_CODES" });
  sending.set(phone, Date.now() + 30_000);
}
export function endSend(phone: string): void { sending.delete(phone); }

/** Counts one code as sent. Called after a successful send, so a provider failure costs the customer no try (audit C-13). */
export async function recordCodeSent(phone: string): Promise<void> {
  if (config.authRateLimit) await writeAudit({ action: "customer.code_sent", target: hashed(phone) });
}

export async function checkCodeLimit(phone: string): Promise<void> {
  if (!config.authRateLimit) return;
  const target = hashed(phone);
  const now = Date.now();
  const sent = (await prisma.auditLog.findMany({ where: { action: "customer.code_sent", target, createdAt: { gte: new Date(now - 86_400_000) } }, select: { createdAt: true } }))
    .map((r) => now - r.createdAt.getTime());
  // shortcut: count-then-insert can exceed the limit slightly under parallel sends; bounded by the per-IP limit, move to a DB-side counter when real SMS exists.
  if (sent.length >= config.customerCodesPerNumberPerDay
    || sent.filter((age) => age < 3600_000).length >= config.customerCodesPerNumberPerHour
    || sent.some((age) => age < config.customerCodeGapSeconds * 1000)) throw new APIError("TOO_MANY_REQUESTS", { message: "TOO_MANY_CODES" });
}
