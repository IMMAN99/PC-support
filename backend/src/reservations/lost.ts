import { sendVisitCancelled } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { OFFICE } from "./closing.js";
import { smsDate, tehranIso } from "./office-days.js";

/** The history line of a cancelled time; the customer's page turns it into its own words. */
export const TIME_LOST = "office closed: time cancelled";

/**
 * The office is closed at this reservation's time and the customer couldn't be reached: the time is cancelled, not the request
 * (its technician, history and held credit stay), and the customer gets one SMS. False when somebody else dealt with it first.
 */
export async function loseTime(id: string, by: "staff" | "timer", actorId: string | null): Promise<boolean> {
  const r = await prisma.serviceRequest.findUnique({ where: { id }, select: { appointmentAt: true, closureAt: true, customerPhone: true } });
  if (!r?.appointmentAt || !r.closureAt) return false;
  const at = r.appointmentAt;
  const won = await prisma.$transaction(async (tx) => {
    const { count } = await tx.serviceRequest.updateMany({ where: { id, ...OFFICE, appointmentAt: at, closureAt: { not: null } },
      data: { appointmentAt: null, closureAt: null, lostDay: new Date(tehranIso(at)), lostSmsFailed: false } });
    if (!count) return false;
    await tx.requestEvent.create({ data: { requestId: id, actorId, fromStatus: OFFICE.status, toStatus: OFFICE.status, note: TIME_LOST } });
    await tx.auditLog.create({ data: { action: "request.time_lost", actorId, target: id, details: { from: at.toISOString(), by } } });
    return true;
  });
  if (!won) return false;
  const sent = !!r.customerPhone && await sendVisitCancelled(r.customerPhone, smsDate(at)).catch(() => false);
  // still without a time: the staff page says that nobody was told; a time set meanwhile clears it
  if (!sent) await prisma.serviceRequest.updateMany({ where: { id, lostDay: { not: null } }, data: { lostSmsFailed: true } });
  return true;
}
