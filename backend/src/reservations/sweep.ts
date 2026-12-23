import { SmsError, sendVisitReminder } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { markMissed, OFFICE } from "./closing.js";
import { loseTime } from "./lost.js";
import { addDays, smsDate, smsTime, tehranAt, tehranIso } from "./office-days.js";

const HOUR = 3_600_000;
const later = (a: Date, b: Date) => (a > b ? a : b);

/**
 * When a closed reservation nobody handled is cancelled by itself: 16:00 on the day before, and at least an hour after the closing so staff can call
 * first; but not later than two hours before the visit, and not between 21:00 and 8:00 unless the visit itself is that early.
 */
export function lostDue(at: Date, closureAt: Date): Date {
  const wanted = later(tehranAt(addDays(tehranIso(at), -1), 16), new Date(closureAt.getTime() + HOUR)), latest = new Date(at.getTime() - 2 * HOUR);
  const due = later(wanted < latest ? wanted : latest, closureAt), day = tehranIso(due);
  const morning = due < tehranAt(day, 8) ? tehranAt(day, 8) : due >= tehranAt(day, 21) ? tehranAt(addDays(day, 1), 8) : due;
  return morning < at ? morning : due;
}

/** Every few minutes: cancels closed times that are due and, from 16:00 to 20:00, reminds tomorrow's visitors. */
export async function sweepReservations(now: Date): Promise<{ reminded: number; lost: number }> {
  let lost = 0;
  const failed = (id: string) => (e: unknown) => { console.error(`Reservations: request ${id} not handled:`, (e as { code?: string })?.code ?? "error"); return false; }; // the rest still go; tried again next round
  await markMissed(now);
  const closed = await prisma.serviceRequest.findMany({ where: { ...OFFICE, closureAt: { not: null }, appointmentAt: { gt: now } }, select: { id: true, appointmentAt: true, closureAt: true } });
  for (const r of closed) if (lostDue(r.appointmentAt!, r.closureAt!) <= now && await loseTime(r.id, "timer", null, { appointmentAt: r.appointmentAt!, closureAt: r.closureAt! }).catch(failed(r.id))) lost++;

  const today = tehranIso(now), four = tehranAt(today, 16);
  if (now < four || now > tehranAt(today, 20)) return { reminded: 0, lost };
  const tomorrow = addDays(today, 1), day = new Date(tomorrow);
  const due = await prisma.serviceRequest.findMany({ select: { id: true, appointmentAt: true, customerPhone: true, remindedDay: true }, where: { ...OFFICE, closureAt: null, customerPhone: { not: null },
    appointmentAt: { gte: tehranAt(tomorrow, 0), lt: tehranAt(tomorrow, 24) }, OR: [{ remindedDay: null }, { remindedDay: { not: day } }] } });
  let reminded = 0;
  for (const r of due) if (await remind(r, day, four).catch(failed(r.id))) reminded++;
  return { reminded, lost };
}

async function remind(r: { id: string; appointmentAt: Date | null; customerPhone: string | null; remindedDay: Date | null }, day: Date, four: Date): Promise<boolean> {
  // agreed this same afternoon: they have just heard the time
  if (await prisma.auditLog.count({ where: { target: r.id, action: { in: ["request.appointment_scheduled", "request.visit_rescheduled"] }, createdAt: { gte: four } } })) return false;
  // marked before the send, so a second run at the same time skips it; a refused send takes the mark back for the next round, a doubtful one doesn't (it may have arrived)
  const { count } = await prisma.serviceRequest.updateMany({ where: { id: r.id, ...OFFICE, closureAt: null, appointmentAt: r.appointmentAt, remindedDay: r.remindedDay }, data: { remindedDay: day } });
  if (!count) return false;
  try { return await sendVisitReminder(r.customerPhone!, smsDate(r.appointmentAt!), smsTime(r.appointmentAt!)); }
  catch (e) { if (!(e instanceof SmsError && e.doubtful)) await prisma.serviceRequest.updateMany({ where: { id: r.id, remindedDay: day }, data: { remindedDay: r.remindedDay } }); throw e; }
}
