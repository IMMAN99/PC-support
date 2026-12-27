import { createHmac } from "node:crypto";
import { config } from "../config.js";
import { activeMonth } from "../plans/plans.js";
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Prisma, Quote, QuoteKind } from "../generated/prisma/client.js";
import { readSettings } from "../policy/load.js";
import { holdForQuote, releaseQuote } from "../credits/ledger.js";
import { prisma } from "../prisma.js";
import { earnFor } from "../wallet/earnings.js";
import { ACTIVE, latinDigits } from "../requests/rules.js";
import type { RequestActor } from "../requests/moves.js";

/** Job money rules (claude/Poshtiban_PC_Job_Money_Design.md). */
export type Tx = Prisma.TransactionClient;
export const QUOTE_OPEN_STATUSES = [...ACTIVE, "appointment_scheduled"] as const;

/** A remote-tool device ID as the technician typed it: Latin digits, no spaces, lower case; 4–40 of [a-z0-9-]. */
export function normDevice(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const d = latinDigits(v).replace(/\s+/g, "").toLowerCase();
  return /^[a-z0-9-]{4,40}$/.test(d) ? d : null;
}

/** Keyed hash of a mobile number or device ID: enough to give the free check and the welcome discount once, and no personal data after the account is gone. */
export const onceKey = (v: string) => createHmac("sha256", config.authSecret).update(`once:${v}`).digest("hex");

/** The welcome discount, unless this phone or device already used it on a live or charged quote that was not refunded (design §6.5). Both are onceKey hashes. */
export async function welcomeOff(db: Tx | typeof prisma, phone: string | null, deviceId: string | null, customerId: string | null): Promise<number> {
  if (!phone) return 0;
  if (customerId && await activeMonth(db, customerId)) return 0; // subscribers get the plan instead (plans design §2.7)
  const used = await db.quote.count({ where: { offPercent: { gt: 0 }, status: { in: ["accepted", "done", "charged"] }, refundedAt: null,
    OR: [{ phone }, ...(deviceId ? [{ deviceId }] : [])] } });
  return used ? 0 : (await readSettings(db))["jobs.welcome_off_percent"] as number;
}

/** The request, checked: the technician must be its assignee. Admins acting as staff get read-only access elsewhere. */
export async function assigneeRequest(id: string, actor: RequestActor) {
  const r = await prisma.serviceRequest.findUnique({ where: { id }, include: { customer: { select: { phoneNumber: true } } } });
  if (!r) throw new NotFoundException();
  if (actor.kind !== "technician" || r.assigneeId !== actor.id) throw new ForbiddenException("NOT_YOUR_REQUEST");
  return r;
}

/** Booking a technician visit holds the visit fee from credits (design §6.4); too little credit refuses the booking. */
export async function holdVisitFee(tx: Tx, requestId: string, customerId: string): Promise<void> {
  const s = await readSettings(tx), fee = s["jobs.visit_fee_credits"] as number;
  if (fee <= 0) return;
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
  return { id: q.id, kind: q.kind, status: q.status, listCredits: q.listCredits, offPercent: q.offPercent, credits: q.credits,
    reason: q.reason, priceItemName, payMethod: q.payMethod, tomanValue: q.tomanValue, doneAt: q.doneAt, chargedAt: q.chargedAt,
    refundedAt: q.refundedAt, createdAt: q.createdAt, dispute: q.dispute?.status ?? null };
}

export async function quotesOf(requestId: string, kinds?: QuoteKind[]) {
  const qs = await prisma.quote.findMany({ where: { requestId, ...(kinds ? { kind: { in: kinds } } : {}) }, orderBy: { createdAt: "asc" }, include: { dispute: true } });
  const names = new Map((await prisma.priceItem.findMany({ where: { id: { in: qs.map((q) => q.priceItemId).filter((x): x is string => !!x) } } })).map((p) => [p.id, p.name]));
  return qs.map((q) => quoteView(q, q.priceItemId ? names.get(q.priceItemId) ?? null : null));
}

export async function staffMoneyView(requestId: string) {
  const fc = await prisma.freeCheck.findUnique({ where: { requestId } });
  const minutes = (await readSettings())["jobs.free_check_minutes"] as number;
  return { freeCheck: fc ? { startedAt: fc.startedAt, minutes, byPlan: fc.byPlan } : null, quotes: await quotesOf(requestId) };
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

/** Ends the live quotes of a request that changes hands or closes: accepted ones give their hold back. */
export async function releaseLiveQuotes(tx: Tx, requestId: string, kinds: QuoteKind[]): Promise<void> {
  // lock first: an accept committing between the read and the update must not leave a hold behind
  await tx.$queryRaw`SELECT id FROM quote WHERE "requestId" = ${requestId} AND status IN ('sent', 'accepted') FOR UPDATE`;
  const live = await tx.quote.findMany({ where: { requestId, kind: { in: kinds }, status: { in: ["sent", "accepted"] } } });
  for (const q of live) {
    const won = await tx.quote.updateMany({ where: { id: q.id, status: q.status }, data: { status: "cancelled" } });
    if (won.count === 1 && q.status === "accepted" && q.payMethod === "credits") await releaseQuote(tx, q.id);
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
