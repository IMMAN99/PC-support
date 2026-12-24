import { sendVisitCancelled } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { holders, notify, tellMoved } from "../staff-messages/notify.js";
import { OFFICE, smsDate, tehranIso } from "./office-days.js";

/** The history line of a cancelled time; the customer's page turns it into its own words. */
export const TIME_LOST = "office closed: time cancelled";

/**
 * The office is closed at this reservation's time and the customer couldn't be reached: the time is cancelled, not the request
 * (its technician, history and held credit stay), and the customer gets one SMS. False when somebody else dealt with it first.
 */
export async function loseTime(id: string, by: "staff" | "timer", actorId: string | null, seen?: { appointmentAt: Date; closureAt: Date }): Promise<boolean> {
  const r = await prisma.serviceRequest.findUnique({ where: { id } });
  if (!r?.appointmentAt || !r.closureAt) return false;
  const at = r.appointmentAt, closureAt = r.closureAt;
  if (seen && (+seen.appointmentAt !== +at || +seen.closureAt !== +closureAt)) return false; // the timer judged an older closing
  const won = await prisma.$transaction(async (tx) => {
    const { count } = await tx.serviceRequest.updateMany({ where: { id, ...OFFICE, appointmentAt: at, closureAt },
      // "not told" until the provider says yes, so a crash or a doubtful answer in between ends in a call
      data: { appointmentAt: null, closureAt: null, lostDay: new Date(tehranIso(at)), lostSmsFailed: true } });
    if (!count) return false;
    await tx.requestEvent.create({ data: { requestId: id, actorId, fromStatus: OFFICE.status, toStatus: OFFICE.status, note: TIME_LOST } });
    await tx.auditLog.create({ data: { action: "request.time_lost", actorId, target: id, details: { from: at.toISOString(), by } } });
    await tellMoved(tx, r, await tx.serviceRequest.findUniqueOrThrow({ where: { id } }), actorId);
    return true;
  });
  if (!won) return false;
  const sent = !!r.customerPhone && await sendVisitCancelled(r.customerPhone, smsDate(at)).catch(() => false);
  if (sent) await prisma.serviceRequest.updateMany({ where: { id, appointmentAt: null, lostDay: new Date(tehranIso(at)) }, data: { lostSmsFailed: false } });
  // the time is cancelled either way, and the page shows the mark
  else await holders(prisma, "reservations.handle", undefined, "support").then((to) => notify(prisma, "lost_sms_failed", id, to, { by: actorId, code: r.code }))
    .catch((e) => console.error("Reservations: no message about a failed SMS:", (e as { code?: string })?.code ?? "error"));
  return true;
}
