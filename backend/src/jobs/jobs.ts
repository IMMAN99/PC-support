import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { Prisma, Quote, QuoteKind } from "../generated/prisma/client.js";
import { readSettings } from "../policy/load.js";
import { prisma } from "../prisma.js";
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

/** The welcome discount, unless this phone or device already used it on a live or charged quote (design §6.5). */
export async function welcomeOff(db: Tx | typeof prisma, phone: string | null, deviceId: string | null): Promise<number> {
  if (!phone) return 0;
  const used = await db.quote.count({ where: { offPercent: { gt: 0 }, status: { in: ["accepted", "done", "charged"] },
    OR: [{ phone }, ...(deviceId ? [{ deviceId }] : [])] } });
  return used ? 0 : (await readSettings())["jobs.welcome_off_percent"] as number;
}

/** The request, checked: the technician must be its assignee. Admins acting as staff get read-only access elsewhere. */
export async function assigneeRequest(id: string, actor: RequestActor) {
  const r = await prisma.serviceRequest.findUnique({ where: { id }, include: { customer: { select: { phoneNumber: true } } } });
  if (!r) throw new NotFoundException();
  if (actor.kind !== "technician" || r.assigneeId !== actor.id) throw new ForbiddenException("NOT_YOUR_REQUEST");
  return r;
}

/** Visit-fee hook: filled by the visit-fee code (Task 7). */
export async function chargeVisit(_tx: Tx, _requestId: string, _by: "visit"): Promise<boolean> { return false; }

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
  return { freeCheck: fc ? { startedAt: fc.startedAt, minutes } : null, quotes: await quotesOf(requestId) };
}

export const conflict = (code: string) => new ConflictException(code);
export const badRequest = (code: string) => new BadRequestException(code);
