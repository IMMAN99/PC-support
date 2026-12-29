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
const hashed = (bucket: string) => createHash("sha256").update(config.authSecret + bucket).digest("hex");
/** A worker's second step, asked for after the right password, counts apart from the codes anybody can ask for: strangers must not use up somebody's way to work. */
const bucketOf = (phone: string, proven: boolean) => (proven ? `second:${phone}` : phone);

/** Customers and workers: both sign in by SMS. */
const hasAccount = async (phone: string) => await prisma.user.count({ where: { phoneNumber: phone } }) > 0;

// shortcut: single process only; the quota row is written after the send, so this set stops parallel sends to one number. Use a DB/Redis lock if the API runs more than one process.
const sending = new Map<string, number>(); // number -> expiry; the expiry frees a number if endSend never runs
export function beginSend(phone: string, proven = false): void {
  const bucket = bucketOf(phone, proven);
  if (!config.authRateLimit) return;
  if ((sending.get(bucket) ?? 0) > Date.now()) throw new APIError("TOO_MANY_REQUESTS", { message: "TOO_MANY_CODES" });
  sending.set(bucket, Date.now() + 30_000);
}
export function endSend(phone: string, proven = false): void { sending.delete(bucketOf(phone, proven)); }

/** Counts one code as sent. Called after a successful send, so a provider failure costs the customer no try (audit C-13). */
export async function recordCodeSent(phone: string, ip: string | null, proven = false): Promise<void> {
  if (!config.authRateLimit) return;
  const known = await hasAccount(phone);
  await writeAudit({ action: "customer.code_sent", target: hashed(bucketOf(phone, proven)), ip, ...(known ? {} : { details: { newNumber: true } }) });
}

/** Refuses every send once all customers together used `customerCodesPerDayGlobal` codes in 24 hours (SMS cost cap, audit F-01).
 *  One audit row per day and a console.error mark the first refusal so it can alert. */
async function checkGlobalCap(phone: string): Promise<void> {
  const since = new Date(Date.now() - 86_400_000);
  const used = await prisma.auditLog.count({ where: { action: "customer.code_sent", createdAt: { gte: since } } });
  if (used < config.customerCodesPerDayGlobal - config.customerCodesReservedForCustomers) return;
  // The last `customerCodesReservedForCustomers` codes are for numbers that already have an account.
  if (used < config.customerCodesPerDayGlobal && await hasAccount(phone)) return;
  if (used < config.customerCodesPerDayGlobal) throw new APIError("TOO_MANY_REQUESTS", { message: "TOO_MANY_CODES" }); // inside the reserve: no alert, the cap itself is not reached
  if (!(await prisma.auditLog.count({ where: { action: "sms.daily_cap_reached", createdAt: { gte: since } } }))) {
    await writeAudit({ action: "sms.daily_cap_reached", details: { cap: config.customerCodesPerDayGlobal } });
    console.error(`ALERT: customer SMS daily cap (${config.customerCodesPerDayGlobal}) reached; sends are refused`);
  }
  throw new APIError("TOO_MANY_REQUESTS", { message: "TOO_MANY_CODES" });
}

/** Codes from one address to numbers that are not customers yet, per 24 hours: one address cannot use up the new-customer
 *  share of the global cap. High enough for a shared carrier address (CGNAT); existing customers are never counted against it. */
async function checkNewNumbersPerIp(phone: string, ip: string | null): Promise<void> {
  if (!ip) return;
  if (await hasAccount(phone)) return;
  const fromIp = await prisma.auditLog.count({ where: { action: "customer.code_sent", ip, createdAt: { gte: new Date(Date.now() - 86_400_000) },
    details: { path: ["newNumber"], equals: true } } }); // only sends to new numbers: a shared address busy with customers' sign-ins is not held
  if (fromIp >= config.customerCodesNewPerIpPerDay) throw new APIError("TOO_MANY_REQUESTS", { message: "TOO_MANY_CODES" });
}

/** The hourly limit, the gap and the any-address daily ceiling count the number's sends from any address; the daily limit
 *  only the sends from `ip`, so a stranger's requests cannot use up the customer's day (audit F-01). */
export async function checkCodeLimit(phone: string, ip: string | null, proven = false): Promise<void> {
  if (!config.authRateLimit) return;
  await checkGlobalCap(phone);
  await checkNewNumbersPerIp(phone, ip);
  const target = hashed(bucketOf(phone, proven));
  const now = Date.now();
  const rows = await prisma.auditLog.findMany({ where: { action: "customer.code_sent", target, createdAt: { gte: new Date(now - 86_400_000) } }, select: { createdAt: true, ip: true } });
  const sent = rows.map((r) => now - r.createdAt.getTime());
  const sentFromIp = rows.filter((r) => r.ip === ip).length;
  // shortcut: count-then-insert can exceed the limit slightly under parallel sends; bounded by the per-IP limit, move to a DB-side counter when real SMS exists.
  if (sentFromIp >= config.customerCodesPerNumberPerDay || rows.length >= config.customerCodesPerNumberPerDayAnyIp
    || sent.filter((age) => age < 3600_000).length >= config.customerCodesPerNumberPerHour
    || sent.some((age) => age < config.customerCodeGapSeconds * 1000)) throw new APIError("TOO_MANY_REQUESTS", { message: "TOO_MANY_CODES" });
}
