import { sendChoiceClosed, sendChoiceReminder, SmsError } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { isNight } from "../wallet/earnings.js";
import { closeUnanswered, smsNumber, WAITING_CHOICE } from "./handover.js";

const DAY = 86_400_000;

/**
 * Every few minutes from 9:00 to 21:00 in Tehran: a customer who hasn't chosen gets one reminder a day after the handover; after three days
 * the request closes. The reminder says «تا ۲ روز دیگر», so a late one moves the closing. `remind` is for tests.
 */
export async function sweepHandovers(now: Date, remind = sendChoiceReminder): Promise<{ reminded: number; closed: number }> {
  let reminded = 0, closed = 0;
  if (isNight(now, 21, 9)) return { reminded, closed };
  const failed = (code: string) => (e: unknown) => { console.error(`Handover: ${code} not handled:`, (e as { code?: string })?.code ?? "error"); return false; }; // the rest still go; tried again next round
  const rows = await prisma.serviceRequest.findMany({ where: { status: WAITING_CHOICE, isSample: false, handedOverAt: { lte: new Date(now.getTime() - DAY) } },
    select: { id: true, code: true, customerId: true, customerPhone: true, handedOverAt: true, choiceRemindedAt: true } });
  for (const r of rows) {
    const phone = await smsNumber(prisma, r);
    if (now.getTime() >= Math.max(r.handedOverAt!.getTime() + 3 * DAY, (r.choiceRemindedAt?.getTime() ?? 0) + 2 * DAY)) {
      if (!await closeUnanswered(r.id, null).catch(failed(r.code))) continue;
      closed++;
      if (phone) await sendChoiceClosed(phone, r.code).catch(failed(r.code));
    } else if (!r.choiceRemindedAt && phone && await tell(r.id, phone, r.code).catch(failed(r.code))) reminded++;
  }
  return { reminded, closed };

  async function tell(id: string, phone: string, code: string): Promise<boolean> {
    // marked before the send, so a second round skips it; a refused send takes the mark back, a doubtful one doesn't (it may have arrived)
    if (!(await prisma.serviceRequest.updateMany({ where: { id, status: WAITING_CHOICE, choiceRemindedAt: null }, data: { choiceRemindedAt: now } })).count) return false;
    try { return await remind(phone, code); }
    catch (e) { if (!(e instanceof SmsError && e.doubtful)) await prisma.serviceRequest.updateMany({ where: { id, choiceRemindedAt: now }, data: { choiceRemindedAt: null } }); throw e; }
  }
}
