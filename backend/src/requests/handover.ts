import { ConflictException, NotFoundException } from "@nestjs/common";
import type { RequestStatus } from "../generated/prisma/enums.js";
import type { Prisma, ServiceRequest } from "../generated/prisma/client.js";
import { releaseQuote } from "../credits/ledger.js";
import { badRequest, holdVisitFee, lockLiveQuotes, MAX_SERVICES, releaseLiveQuotes, type Tx } from "../jobs/jobs.js";
import { tellDone } from "../jobs/tell-done.js";
import { sendHandover } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import type { chosenDay } from "../reservations/closing.js";
import { tellMoved } from "../staff-messages/notify.js";
import { ACTIVE } from "./rules.js";

/** In-person handover (claude/Poshtiban_PC_Services_In_Person_Design.md §7): the same request and code; while the customer chooses nobody works on it. */
export const WAITING_CHOICE = "awaiting_choice" as const;

type Asked = { priceItemId: string; quantity: number; listCredits: number; credits: number };

/** The locked request, as it is now: price rows first, then the request, as everywhere. */
export async function locked(tx: Tx, id: string): Promise<ServiceRequest> {
  await lockLiveQuotes(tx, id);
  return tx.serviceRequest.findUniqueOrThrow({ where: { id } });
}

/** Writes the change, its history line and the audit entry (never the texts), and tells whom it concerns. */
export async function save(tx: Tx, r: ServiceRequest, data: Prisma.ServiceRequestUpdateInput & { status: RequestStatus }, action: string, actorId: string | null, byCustomer: boolean, details: Prisma.InputJsonObject = {}, note: string | null = null) {
  const now = await tx.serviceRequest.update({ where: { id: r.id }, data });
  await tx.requestEvent.create({ data: { requestId: r.id, actorId, fromStatus: r.status, toStatus: data.status, byCustomer, note } });
  await tx.auditLog.create({ data: { action, actorId, target: r.id, details: { from: r.status, to: data.status, ...details } } });
  await tellMoved(tx, r, now, actorId, byCustomer);
  return now;
}

/** The number the customer has now, else the one on the request. */
export const smsNumber = async (db: Tx | typeof prisma, r: { customerId: string | null; customerPhone: string | null }) =>
  (r.customerId ? (await db.user.findUnique({ where: { id: r.customerId }, select: { phoneNumber: true } }))?.phoneNumber : null) ?? r.customerPhone;

/** The technician can't finish this online: accepted services end as not done, finished ones stay, the request leaves them and the customer chooses. */
export async function handOver(id: string, technicianId: string, input: { text: string; note: string | null; services: Asked[] }): Promise<void> {
  const r = await prisma.$transaction(async (tx) => {
    const r = await locked(tx, id);
    if (r.assigneeId !== technicianId || !ACTIVE.includes(r.status)) throw new ConflictException("STATUS_CHANGED");
    if (r.type !== "remote") throw new ConflictException("NOT_REMOTE");
    if (!r.customerId) throw new ConflictException("NO_CUSTOMER_ACCOUNT");
    for (const q of await tx.quote.findMany({ where: { requestId: id, kind: "job", status: "accepted" } })) {
      await tx.quote.update({ where: { id: q.id }, data: { status: "not_fixed" } });
      if (q.payMethod === "credits") await releaseQuote(tx, q.id);
    }
    await releaseLiveQuotes(tx, id, ["job"], true);
    const open = await tx.quote.findMany({ where: { requestId: id, kind: "job", status: "asked" }, select: { priceItemId: true } });
    const more = input.services.filter((s) => !open.some((q) => q.priceItemId === s.priceItemId));
    if (open.length + more.length > MAX_SERVICES) throw badRequest("INVALID_SERVICES");
    const at = Date.now();
    // the customer sees them on the page, can take them out, and asks for them by sending the choice
    if (more.length) await tx.quote.createMany({ data: more.map((s, i) => ({ ...s, requestId: id, kind: "job" as const, customerId: r.customerId, byCustomer: true, status: "asked" as const, createdAt: new Date(at + i) })) });
    // the urgent fee also bought the place at the top of the queue; a subscriber's own priority has no fee and stays
    const paidPlace = await tx.quote.count({ where: { requestId: id, kind: "urgent_fee" } }) > 0;
    await save(tx, r, { status: WAITING_CHOICE, assigneeId: null, claimedAt: null, waitingSince: null, urgent: false, urgentUntil: null, priority: r.priority && !paidPlace, handoverText: input.text, handoverNote: input.note,
      handedOverById: technicianId, handedOverAt: new Date(at), choiceRemindedAt: null, choiceNote: null }, "request.handed_over", technicianId, false, { services: more.length });
    return { code: r.code, phone: await smsNumber(tx, r) };
  });
  await tellDone(id);
  if (r.phone) await sendHandover(r.phone, r.code).catch((e) => console.error(`Handover SMS for ${r.code} not sent:`, (e as { code?: string })?.code ?? "error")); // a failed SMS doesn't undo it; the reminder follows
}

export interface Home { address: string; neighbourhood: string; lat: number | null; lng: number | null; cost: unknown }
export interface Place { home: Home | null; day: Awaited<ReturnType<typeof chosenDay>>; note: string | null }

/** The customer agrees and sends: from here on it is an ordinary in-person request. A home visit's cost is held now, at the amount they saw. */
export const choosePlace = (id: string, customerId: string, { home, day, note }: Place) => prisma.$transaction(async (tx) => {
  const r = await locked(tx, id);
  if (r.status !== WAITING_CHOICE) throw new ConflictException("STATUS_CHANGED");
  if (home && await officeOnly(tx, id)) throw new ConflictException("OFFICE_ONLY");
  const now = await save(tx, r, { status: "new", type: "onsite", ...day, lostDay: null, lostSmsFailed: false, visitChoice: home ? "visit" : "office", choiceNote: note,
    address: home?.address ?? null, neighbourhood: home?.neighbourhood ?? null, locationLat: home?.lat ?? null, locationLng: home?.lng ?? null }, "request.place_chosen", customerId, true, { place: home ? "visit" : "office" });
  if (home) await holdVisitFee(tx, id, customerId, home.cost);
  return now;
});

/** Whether a service still open on this request can only be done in the office. */
export async function officeOnly(db: Tx | typeof prisma, requestId: string): Promise<boolean> {
  const ids = (await db.quote.findMany({ where: { requestId, kind: "job", status: { in: ["asked", "sent", "accepted"] } }, select: { priceItemId: true } })).flatMap((q) => q.priceItemId ?? []);
  return await db.priceItem.count({ where: { id: { in: ids }, place: "office" } }) > 0;
}

/** Back to the online queue: the customer wants no in-person service, or (`staff`) the handover was a mistake and nobody has accepted it yet. */
export const backOnline = (id: string, actorId: string, staff: boolean) => prisma.$transaction(async (tx) => {
  const r = await locked(tx, id);
  if (r.status !== WAITING_CHOICE && !(staff && r.status === "new" && r.type === "onsite" && r.handedOverAt)) throw new ConflictException("STATUS_CHANGED");
  if (await tx.quote.count({ where: { requestId: id, kind: "visit_fee", status: "charged", refundedAt: null } })) throw new ConflictException("VISIT_PAID"); // somebody has been there
  await releaseLiveQuotes(tx, id, ["visit_fee"]);
  const inPerson = await tx.priceItem.findMany({ where: { place: { not: "any" } }, select: { id: true } });
  await tx.quote.updateMany({ where: { requestId: id, kind: "job", status: "asked", priceItemId: { in: inPerson.map((p) => p.id) } }, data: { status: "cancelled" } });
  return save(tx, r, { status: "new", type: "remote", visitChoice: null, address: null, neighbourhood: null, locationLat: null, locationLng: null, choiceNote: null,
    preferredDay: null, preferredDate: null, preferredSlot: null, lostDay: null, lostSmsFailed: false, homeOfferedAt: null }, "request.back_online", actorId, !staff);
});

/** Ends a request whose customer wants no in-person service, or (`actorId` null) never answered. Finished work stays to be confirmed and paid. False when somebody was faster. */
export const closeUnanswered = (id: string, actorId: string | null) => prisma.$transaction(async (tx) => {
  const r = await locked(tx, id);
  if (r.status !== WAITING_CHOICE) return false;
  await releaseLiveQuotes(tx, id, ["job", "visit_fee", "urgent_fee"]);
  const worked = await tx.quote.count({ where: { requestId: id, kind: "job", status: { in: ["done", "charged"] } } }) > 0;
  await save(tx, r, { status: worked ? "resolved" : "cancelled", closedAt: new Date() }, "request.closed_unanswered", actorId, !!actorId);
  return true;
});

/** This customer's request with that code, or 404. */
export async function ownRequest(code: string, customerId: string) {
  const r = await prisma.serviceRequest.findFirst({ where: { code, customerId }, select: { id: true, code: true } });
  if (!r) throw new NotFoundException();
  return r;
}
