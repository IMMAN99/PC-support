import { createHmac } from "node:crypto";
import { lockNumber } from "../codes/codes.js";
import { config } from "../config.js";
import { activeMonth } from "../plans/plans.js";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Prisma, Quote, QuoteKind } from "../generated/prisma/client.js";
import { readSettings } from "../policy/load.js";
import { holdForQuote, releaseQuote } from "../credits/ledger.js";
import { assertShown, creditToman } from "../credits/pricing.js";
import { prisma } from "../prisma.js";
import { earnFor, payToman } from "../wallet/earnings.js";
import { ACTIVE, latinDigits } from "../requests/rules.js";
import type { RequestActor } from "../requests/moves.js";

/** Prices that used the welcome discount: live or charged, not refunded. */
const WELCOME_USED = { offPercent: { gt: 0 }, status: { in: ["accepted", "done", "charged"] }, refundedAt: null } satisfies Prisma.QuoteWhereInput;

/** Job money rules (claude/Poshtiban_PC_Job_Money_Design.md). */
export type Tx = Prisma.TransactionClient;
/** Services on one request at a time, and how many of one (services design §4). */
export const MAX_SERVICES = 10, MAX_COUNT = 20;
export const QUOTE_OPEN_STATUSES = [...ACTIVE, "appointment_scheduled"] as const;

/** A remote-tool device ID as the technician typed it: Latin digits, no spaces, lower case; 4–40 of [a-z0-9-]. */
export function normDevice(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const d = latinDigits(v).replace(/\s+/g, "").toLowerCase();
  return /^[a-z0-9-]{4,40}$/.test(d) ? d : null;
}

/** Keyed hash of a mobile number or device ID: enough to give the free check and the welcome discount once, and no personal data after the account is gone. */
export const onceKey = (v: string) => createHmac("sha256", config.authSecret).update(`once:${v}`).digest("hex");

/** A person's new number takes along that the free check and the welcome discount were used. If the new number has used one itself, the old one keeps its own:
 *  going back and forth between two numbers must not make either of them new again. */
export async function moveOnceKeys(tx: Tx, from: string, to: string): Promise<void> {
  const old = onceKey(from), phone = onceKey(to);
  for (const k of [old, phone].sort()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`welcome:${k}`}))`;
  if (!await tx.quote.count({ where: { phone, ...WELCOME_USED } })) await tx.quote.updateMany({ where: { phone: old }, data: { phone } });
  for (const k of [old, phone].sort()) await lockNumber(tx, k);
  await tx.$executeRaw`UPDATE payment p SET "phoneKey" = ${phone} WHERE p."phoneKey" = ${old}
    AND NOT EXISTS (SELECT 1 FROM payment o WHERE o."phoneKey" = ${phone} AND o."giftCodeId" = p."giftCodeId" AND o.status = 'paid' AND o."giftCredits" > 0)`;
  if (!await tx.freeCheck.count({ where: { phone, byPlan: false } })) await tx.freeCheck.updateMany({ where: { phone: old, byPlan: false }, data: { phone } });
}

/** Credits off per service: `percent` of each, in order, until `left` is used up. The portal shows the same sum (portal/src/api.ts linesOff). */
export function linesOff(list: number[], percent: number, left: number): number[] {
  return list.map((c) => { const off = Math.min(Math.floor(c * percent / 100), left); left -= off; return off; });
}

/** A visit at the customer's: the set appointment counts, before that what they asked for. */
export const isHome = (r: { appointmentKind: string | null; visitChoice: string | null }) => (r.appointmentKind ?? (r.visitChoice === "visit" ? "onsite" : "office")) === "onsite";
/** Whether a service with this place suits the request: remote takes only what can be done remotely, a home visit nothing that needs the office. */
export const fitsPlace = (type: string, home: boolean, place: string) => type === "remote" ? place === "any" : !home || place !== "office";

/** The number and the device a request's welcome discount is tied to, as onceKey hashes. */
export async function welcomeKeys(db: Tx | typeof prisma, requestId: string) {
  const r = await db.serviceRequest.findUniqueOrThrow({ where: { id: requestId }, select: { customerPhone: true, customer: { select: { phoneNumber: true } }, freeCheck: { select: { deviceId: true } } } });
  const number = r.customer?.phoneNumber ?? r.customerPhone;
  return { phone: number ? onceKey(number) : null, deviceId: r.freeCheck?.deviceId ?? null };
}

/** The welcome discount covers the whole first request, up to jobs.welcome_max_credits off: nothing if this phone or device used it on another
 *  request (live or charged, not refunded), and otherwise what this request's own services have left of it. */
export async function welcomeLeft(db: Tx | typeof prisma, requestId: string, customerId: string | null): Promise<{ percent: number; left: number }> {
  const none = { percent: 0, left: 0 }, { phone, deviceId } = await welcomeKeys(db, requestId);
  if (!phone) return none;
  if (customerId && await activeMonth(db, customerId)) return none; // subscribers get the plan instead (plans design §2.7)
  const used = await db.quote.findMany({ where: { ...WELCOME_USED,
    OR: [{ phone }, ...(deviceId ? [{ deviceId }] : []), { requestId }] }, select: { requestId: true, listCredits: true, credits: true } });
  if (used.some((q) => q.requestId !== requestId)) return none;
  const s = await readSettings(db);
  const left = (s["jobs.welcome_max_credits"] as number) - used.reduce((n, q) => n + q.listCredits - q.credits, 0);
  const percent = s["jobs.welcome_off_percent"] as number;
  return left > 0 && percent > 0 ? { percent, left } : none;
}

/** Accepts `lines` (locked by the caller, all of this request) for the customer: the discount, the hold and the credit price of today. All or nothing.
 *  `shown` is the total the customer saw; another one is refused, so nobody pays an amount they didn't see. */
export async function acceptLines(tx: Tx, req: { id: string; customerId: string }, lines: Quote[], pay: "credits" | "direct", shown: number, shownToman?: unknown) {
  const keys = await welcomeKeys(tx, req.id);
  for (const k of [keys.phone, keys.deviceId].filter((x): x is string => !!x).sort()) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`welcome:${k}`}))`;
  const { percent, left } = await welcomeLeft(tx, req.id, req.customerId);
  const off = linesOff(lines.map((q) => q.listCredits), percent, left);
  const total = lines.reduce((n, q, i) => n + q.listCredits - off[i], 0);
  if (total !== shown) throw new ConflictException(`TOTAL_CHANGED:${total}`);
  const toman = await creditToman(tx);
  if (pay === "direct") assertShown(shownToman, total * toman); // they pay this amount by hand
  for (const [i, q] of lines.entries()) {
    const credits = q.listCredits - off[i];
    await tx.quote.update({ where: { id: q.id }, data: { status: "accepted", payMethod: pay, acceptedAt: new Date(), credits, offPercent: off[i] ? percent : 0, ...keys, creditToman: toman } });
    const tomanValue = pay === "credits" ? (await holdForQuote(tx, req.customerId, credits, q.id)).tomanValue : credits * toman;
    await tx.quote.update({ where: { id: q.id }, data: { tomanValue } });
  }
  return total;
}

/** The request, checked: the technician must be its assignee. Admins acting as staff get read-only access elsewhere. */
export async function assigneeRequest(id: string, actor: RequestActor) {
  const r = await prisma.serviceRequest.findUnique({ where: { id }, include: { customer: { select: { phoneNumber: true } } } });
  if (!r) throw new NotFoundException();
  if (actor.kind !== "technician" || r.assigneeId !== actor.id) throw new ForbiddenException("NOT_YOUR_REQUEST");
  return r;
}

/** What a home visit would still cost this request: nothing while its cost is held or paid (services design §7: never twice). */
export async function visitFeeDue(db: Tx | typeof prisma, requestId: string): Promise<number> {
  if (await db.quote.count({ where: { requestId, kind: "visit_fee", status: { in: ["accepted", "charged"] }, refundedAt: null } })) return 0;
  return Math.max(0, (await readSettings(db))["jobs.visit_fee_credits"] as number);
}

/** Booking a technician visit holds the visit fee from credits (design §6.4); too little credit refuses the booking.
 *  `agreed`: the amount the customer saw; another one is refused. */
export async function holdVisitFee(tx: Tx, requestId: string, customerId: string, agreed?: unknown): Promise<void> {
  const s = await readSettings(tx), fee = await visitFeeDue(tx, requestId);
  if (agreed !== undefined && (agreed ?? 0) !== fee) throw new ConflictException(`COST_CHANGED:${fee}`);
  if (!fee) return;
  const q = await tx.quote.create({ data: { requestId, kind: "visit_fee", customerId, listCredits: fee, credits: fee, status: "accepted", payMethod: "credits", acceptedAt: new Date() } });
  const { tomanValue } = await holdForQuote(tx, customerId, fee, q.id);
  await tx.quote.update({ where: { id: q.id }, data: { tomanValue, creditToman: s["credits.toman"] as number } });
}

/** The visit happened (or the customer was absent): the held visit fee is charged, once, and never before the booked time. */
export async function chargeVisit(tx: Tx, requestId: string, by: "visit"): Promise<boolean> {
  const q = await tx.quote.findFirst({ where: { requestId, kind: "visit_fee", status: "accepted" }, include: { request: { select: { appointmentAt: true } } } });
  if (!q) return false;
  if (!q.request.appointmentAt || q.request.appointmentAt > new Date()) throw new ConflictException("VISIT_NOT_DUE");
  return chargeQuote(tx, q.id, by);
}

export function quoteView(q: Quote & { dispute?: { status: string } | null }, priceItemName: string | null) {
  const open = q.status === "sent" || (q.status === "asked" && !q.agreed); // the discount is worked out when the customer accepts; an agreed one shows the amount they said yes to
  return { id: q.id, kind: q.kind, status: q.status, listCredits: q.listCredits, offPercent: open ? 0 : q.offPercent, credits: open ? q.listCredits : q.credits,
    priceItemId: q.priceItemId, quantity: q.quantity, byCustomer: q.byCustomer, toldAt: q.toldAt,
    reason: q.reason, priceItemName, payMethod: q.payMethod, tomanValue: q.tomanValue, doneAt: q.doneAt, chargedAt: q.chargedAt,
    refundedAt: q.refundedAt, createdAt: q.createdAt, dispute: q.dispute?.status ?? null };
}

export async function quotesOf(requestId: string, kinds?: QuoteKind[]) {
  const qs = await prisma.quote.findMany({ where: { requestId, ...(kinds ? { kind: { in: kinds } } : {}) }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { dispute: true } }); // the order the discount is shared out in
  const names = new Map((await prisma.priceItem.findMany({ where: { id: { in: qs.map((q) => q.priceItemId).filter((x): x is string => !!x) } } })).map((p) => [p.id, p.name]));
  return qs.map((q) => quoteView(q, q.priceItemId ? names.get(q.priceItemId) ?? null : null));
}

export async function staffMoneyView(requestId: string) {
  const fc = await prisma.freeCheck.findUnique({ where: { requestId } });
  const minutes = (await readSettings())["jobs.free_check_minutes"] as number;
  const quotes = await quotesOf(requestId), pay = await payToman(requestId);
  return { freeCheck: fc ? { startedAt: fc.startedAt, minutes, byPlan: fc.byPlan } : null, quotes: quotes.map((q) => ({ ...q, payToman: pay.get(q.id) ?? null })) };
}

export const conflict = (code: string) => new ConflictException(code);
export const badRequest = (code: string) => new BadRequestException(code);

/** Charges a quote at most once (guarded status change). The hold is the debit; nothing is written to the customer ledger. */
export async function chargeQuote(tx: Tx, quoteId: string, by: "customer" | "auto" | "dispute" | "visit" | "urgent"): Promise<boolean> {
  const from = by === "visit" || by === "urgent" ? ["accepted" as const] : ["done" as const];
  const won = await tx.quote.updateMany({ where: { id: quoteId, status: { in: from } }, data: { status: "charged", chargedAt: new Date(), chargedBy: by } });
  if (won.count === 1) await earnFor(tx, quoteId); // the technician's share, in the same transaction (pay design §9 rule 2)
  return won.count === 1;
}

/** Holds a request's prices still while it closes or changes hands. The rows first, as everywhere; then the request, so a price that is just being saved is seen too. */
export async function lockLiveQuotes(tx: Tx, requestId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM quote WHERE "requestId" = ${requestId} AND status IN ('asked', 'sent', 'accepted') ORDER BY id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM service_request WHERE id = ${requestId} FOR UPDATE`;
}

/** Ends the live quotes of a request that changes hands or closes: accepted ones give their hold back. With `keep` the request goes to another
 *  technician, so services the customer wants wait for them: as a new line, because the ledger gives back all that was ever held under one id. */
export async function releaseLiveQuotes(tx: Tx, requestId: string, kinds: QuoteKind[], keep = false): Promise<void> {
  await lockLiveQuotes(tx, requestId); // first: an accept committing between the read and the update must not leave a hold behind
  const live = await tx.quote.findMany({ where: { requestId, kind: { in: kinds }, status: { in: keep ? ["sent", "accepted"] : ["asked", "sent", "accepted"] } }, orderBy: { createdAt: "asc" } });
  const fixed = new Set((await tx.priceItem.findMany({ where: { id: { in: live.map((q) => q.priceItemId).filter((x): x is string => !!x) }, credits: { not: null } }, select: { id: true } })).map((p) => p.id));
  for (const q of live) {
    const won = await tx.quote.updateMany({ where: { id: q.id, status: q.status }, data: { status: "cancelled" } });
    if (won.count !== 1) continue;
    if (q.status === "accepted" && q.payMethod === "credits") await releaseQuote(tx, q.id);
    if (keep && q.kind === "job" && (q.byCustomer || q.status === "accepted")) {
      const listCredits = q.priceItemId && fixed.has(q.priceItemId) ? q.listCredits : 0; // no fixed price: the next technician writes their own
      await tx.quote.create({ data: { requestId, kind: "job", customerId: q.customerId, priceItemId: q.priceItemId, reason: q.reason, quantity: q.quantity, byCustomer: true, listCredits, credits: listCredits, status: "asked", createdAt: q.createdAt } });
    }
  }
}

/** The company's share of a job paid directly to the technician, in Toman (design §6.4.1). */
export async function companyShare(tx: Tx, tomanValue: number): Promise<number> {
  return Math.round(tomanValue * ((await readSettings(tx))["jobs.company_share_percent"] as number) / 100 / 1000) * 1000; // rounded to 1,000 Toman
}

/** Job money still moving for a customer: a held, done-not-charged or disputed job (design §6.2.1). */
export async function jobMoneyOpen(db: Tx | typeof prisma, userId: string): Promise<boolean> {
  if (await db.quote.count({ where: { customerId: userId, status: { in: ["accepted", "done"] } } })) return true;
  return (await db.dispute.count({ where: { customerId: userId, status: "open" } })) > 0;
}
