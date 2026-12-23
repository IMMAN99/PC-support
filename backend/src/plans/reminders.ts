import { prisma } from "../prisma.js";
import { readSettings } from "../policy/load.js";
import { sendPlanReminder } from "../messaging/messaging.js";

const DAY_MS = 86_400_000;
/** Jalali date as Iranians read it, on the Tehran calendar day (not UTC). */
const JALALI = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" });

/** Daily: one SMS per plan month, `plans.reminder_days` before it ends, unless the next month is already paid (design §10 rule 11). */
export async function sendPlanReminders(now: Date): Promise<number> {
  const days = (await readSettings())["plans.reminder_days"] as number;
  const due = await prisma.subscription.findMany({
    where: { reminderSentAt: null, userId: { not: null }, startsAt: { lte: now }, endsAt: { gt: now, lte: new Date(now.getTime() + days * DAY_MS) } },
    include: { user: { select: { phoneNumber: true } } },
  });
  let sent = 0;
  for (const m of due) {
    if (await prisma.subscription.count({ where: { userId: m.userId, startsAt: { gte: m.endsAt } } })) continue; // renewed already
    const phone = m.user?.phoneNumber;
    // marked before the send, so a second run at the same time skips it; a failed send takes the mark back for the next daily run, until the month ends
    if (!(await prisma.subscription.updateMany({ where: { id: m.id, reminderSentAt: null }, data: { reminderSentAt: new Date() } })).count) continue;
    try { if (phone && await sendPlanReminder(phone, JALALI.format(m.endsAt))) sent++; }
    catch { await prisma.subscription.updateMany({ where: { id: m.id }, data: { reminderSentAt: null } }); }
  }
  return sent;
}
