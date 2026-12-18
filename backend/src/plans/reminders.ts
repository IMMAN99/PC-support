import { prisma } from "../prisma.js";
import { readSettings } from "../policy/load.js";
import { sendPlanReminder } from "../messaging/messaging.js";

const DAY_MS = 86_400_000;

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
    if (phone && await sendPlanReminder(phone, m.endsAt.toISOString().slice(0, 10)).catch(() => false)) sent++;
    await prisma.subscription.update({ where: { id: m.id }, data: { reminderSentAt: new Date() } });
  }
  return sent;
}
