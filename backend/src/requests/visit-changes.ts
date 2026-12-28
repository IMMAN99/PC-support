import { ConflictException, ForbiddenException } from "@nestjs/common";
import type { RequestStatus } from "../generated/prisma/client.js";
import { holdVisitFee, lockLiveQuotes, releaseLiveQuotes } from "../jobs/jobs.js";
import { sendHomeOffer } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { holders, notify } from "../staff-messages/notify.js";
import { type Home, locked, officeOnly, type Place, save, smsNumber } from "./handover.js";
import { apply, loadOnsite, placeOf, SCHEDULABLE, setTime } from "./moves.js";

/** What staff may change after the customer's choice (claude/Poshtiban_PC_Services_In_Person_Design.md §7 «Later changes»). `mine`: the caller is its technician; otherwise the city lead. */
async function visitOf(id: string, actorId: string, mine: boolean) {
  const r = await loadOnsite(id);
  if (mine && r.assigneeId !== actorId) throw new ForbiddenException("NOT_YOUR_REQUEST");
  return r;
}

/** Home to office, with its time: a held visit cost goes back, one that is paid stays paid. Once the visit's time has come, somebody may have gone: first they say so, or set a new time. */
export async function toOffice(id: string, at: unknown, actorId: string, mine: boolean) {
  const r = await visitOf(id, actorId, mine);
  if (placeOf(r) !== "onsite") throw new ConflictException("ALREADY_OFFICE");
  return setTime(r, at, undefined, actorId, "office", { visitChoice: "office", address: null, neighbourhood: null, locationLat: null, locationLng: null }, async (tx) => {
    await lockLiveQuotes(tx, id);
    if (r.appointmentAt && r.appointmentAt <= new Date() && await tx.quote.count({ where: { requestId: id, kind: "visit_fee", status: "accepted" } })) throw new ConflictException("VISIT_FEE_OPEN");
    await releaseLiveQuotes(tx, id, ["visit_fee"]);
    await notify(tx, "visit_changed", id, [r.assigneeId!], { by: actorId, code: r.code }); // also at the same hour
  });
}

/** A wrong address: the map point belonged to the old one. The history and the log say who and when, not where. */
export async function correctAddress(id: string, { address, neighbourhood }: { address: string; neighbourhood: string }, actorId: string, mine: boolean) {
  const r = await visitOf(id, actorId, mine);
  if (placeOf(r) !== "onsite" || r.status === "resolved" || r.status === "cancelled") throw new ConflictException("NOT_HOME_VISIT");
  return apply(id, r.status, { visitChoice: r.visitChoice, assigneeId: r.assigneeId }, { address, neighbourhood, locationLat: null, locationLng: null }, actorId, r.status, "address corrected", "request.address_corrected",
    { before: async (tx) => { await lockLiveQuotes(tx, id); if (r.assigneeId) await notify(tx, "visit_changed", id, [r.assigneeId], { by: actorId, code: r.code }); } });
}

/** The technician can't go to a visit that has a time: the city lead gives it to somebody else (before a time they release it themselves). */
export async function cannotGo(id: string, technicianId: string) {
  const r = await visitOf(id, technicianId, true);
  if (r.status !== "appointment_scheduled" || !r.appointmentAt) throw new ConflictException("NO_VISIT_TIME");
  if (await prisma.staffMessage.count({ where: { kind: "visit_stuck", target: id } })) return r; // said already; a new time or technician deletes it
  return apply(id, r.status, { assigneeId: technicianId, appointmentAt: r.appointmentAt }, {}, technicianId, r.status, "technician can't go", "request.visit_stuck",
    { before: async (tx) => {
      const leads = (await holders(tx, "onsite.assign")).filter((p) => p !== technicianId);
      await lockLiveQuotes(tx, id);
      await notify(tx, "visit_stuck", id, leads.length ? leads : await holders(tx, "onsite.assign", undefined, "md"), { by: technicianId, code: r.code }); // the only city lead's own visit goes to the managing director
    } });
}

/** Office to home is the customer's decision, because it costs them: this only asks. */
export async function offerHome(id: string, actorId: string, mine: boolean) {
  const r = await visitOf(id, actorId, mine);
  if (placeOf(r) !== "office") throw new ConflictException("ALREADY_HOME");
  if (!SCHEDULABLE.includes(r.status) || !r.assigneeId) throw new ConflictException("NOT_SCHEDULABLE");
  if (!r.customerId) throw new ConflictException("NO_CUSTOMER_ACCOUNT");
  if (await officeOnly(prisma, id)) throw new ConflictException("OFFICE_ONLY");
  if (homeOffered(r)) return; // offered already and still open: no second SMS
  await apply(id, r.status, { visitChoice: r.visitChoice, assigneeId: r.assigneeId, homeOfferedAt: r.homeOfferedAt }, { homeOfferedAt: new Date() }, actorId, r.status, "home visit offered", "request.home_offered");
  try {
    const to = await smsNumber(prisma, r);
    if (to) await sendHomeOffer(to, r.code);
  } catch (e) { console.error(`Home offer SMS for ${r.code} not sent:`, (e as { code?: string })?.code ?? "error"); } // the offer stands: it is on their page
}

/** An offer the customer can still answer. */
export const homeOffered = (r: { type: string; homeOfferedAt: Date | null; status: RequestStatus; assigneeId: string | null; appointmentKind: string | null; visitChoice: string | null }) =>
  !!r.homeOfferedAt && !!r.assigneeId && r.type === "onsite" && placeOf(r) === "office" && SCHEDULABLE.includes(r.status);

/** The customer agrees to the home visit: its cost is held now. An office time ends, and the same technician sets a new one. */
export const acceptHome = (id: string, customerId: string, { home, day, note }: Place & { home: Home }) => prisma.$transaction(async (tx) => {
  const r = await locked(tx, id);
  if (!homeOffered(r)) throw new ConflictException("STATUS_CHANGED");
  if (await officeOnly(tx, id)) throw new ConflictException("OFFICE_ONLY");
  const { cost, lat, lng, ...where } = home;
  await save(tx, r, { status: r.status, ...day, visitChoice: "visit", homeOfferedAt: null, ...where, locationLat: lat, locationLng: lng, ...(note ? { choiceNote: note } : {}), lostDay: null, lostSmsFailed: false,
    ...(r.status === "appointment_scheduled" ? { appointmentKind: "onsite", appointmentAt: null, appointmentNote: null, closureAt: null } : {}) }, "request.home_accepted", customerId, true, {}, "آمدن کارشناس را قبول کردم");
  await notify(tx, "visit_changed", id, [r.assigneeId!], { code: r.code }); // also when it had no time yet
  await holdVisitFee(tx, id, customerId, cost);
});

/** «در دفتر می‌مانم» */
export const stayOffice = (id: string, customerId: string) => prisma.$transaction(async (tx) => {
  const r = await locked(tx, id);
  if (!homeOffered(r)) throw new ConflictException("STATUS_CHANGED");
  await save(tx, r, { status: r.status, homeOfferedAt: null }, "request.home_declined", customerId, true, {}, "در دفتر می‌مانم");
  await notify(tx, "offer_declined", id, [r.assigneeId!], { code: r.code });
});

/** History lines about work between the staff: the customer's page leaves them out. */
export const STAFF_ONLY = ["address corrected", "technician can't go", "home visit offered"];
