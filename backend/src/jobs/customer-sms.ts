import type { Prisma } from "../generated/prisma/client.js";
import { sendPriceReady, sendPriceReminder, sendTaken, SmsError } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { smsNumber } from "../requests/handover.js";
import { ACTIVE } from "../requests/rules.js";
import { isNight } from "../wallet/earnings.js";
import { QUOTE_OPEN_STATUSES } from "./jobs.js";

const MIN = 60_000, DAY = 86_400_000;
const at = (d: Date | null) => d?.getTime() ?? 0;
const ROW = { id: true, code: true, customerId: true, customerPhone: true, customerSeenAt: true, priceSmsAt: true, priceRemindedAt: true, takenSmsAt: true, claimedAt: true } as const;
type Row = Prisma.ServiceRequestGetPayload<{ select: typeof ROW }>;
type Mark = { priceSmsAt?: Date; priceRemindedAt?: Date; takenSmsAt?: Date };

/**
 * Every minute, to a customer who isn't on the request's page: a price nobody saw for two minutes (any hour), one reminder when it is a day old
 * (9:00 to 21:00 in Tehran), and once that a technician took the request. A price older than three days is left alone. `send` is for tests.
 */
export async function sweepCustomerSms(now: Date, send: { ready?: typeof sendPriceReady } = {}): Promise<{ ready: number; reminded: number; taken: number }> {
  const done = { ready: 0, reminded: 0, taken: 0 }, day = !isNight(now, 21, 9), ago = (ms: number) => new Date(now.getTime() - ms);
  const failed = (code: string) => (e: unknown) => { console.error(`Customer SMS for ${code} not sent:`, (e as { code?: string })?.code ?? "error"); return false; }; // the rest still go; tried again next round

  const open = { status: { in: [...QUOTE_OPEN_STATUSES] }, isSample: false };
  const waiting = { kind: "job", status: "sent", updatedAt: { lte: ago(2 * MIN), gt: ago(3 * DAY) } } as const; // updatedAt of a sent price: when it was sent
  const rows = await prisma.serviceRequest.findMany({ where: { ...open, quotes: { some: waiting } }, select: { ...ROW, quotes: { where: { kind: "job", status: "sent" }, select: { id: true, updatedAt: true } } } });
  for (const r of rows) {
    const seen = at(r.customerSeenAt), told = at(r.priceSmsAt), old = (q: { updatedAt: Date }) => now.getTime() - at(q.updatedAt);
    const late = r.quotes.filter((q) => day && old(q) >= DAY && old(q) < 3 * DAY && at(q.updatedAt) > at(r.priceRemindedAt));
    const fresh = r.quotes.filter((q) => old(q) >= 2 * MIN && old(q) < DAY && at(q.updatedAt) > seen && at(q.updatedAt) > told);
    const stands = told > seen && r.quotes.some((q) => at(q.updatedAt) <= told); // the last SMS still waits for a look at the page
    const due = late.length ? late : stands ? [] : fresh;
    if (!due.length) continue;
    // as it was when it was read: answered, taken back, seen or told meanwhile sends nothing
    const where = { ...open, customerSeenAt: r.customerSeenAt, priceSmsAt: r.priceSmsAt, priceRemindedAt: r.priceRemindedAt, quotes: { some: { id: { in: due.map((q) => q.id) }, status: "sent" as const } } };
    if (late.length) { if (await tell(r, where, { priceSmsAt: now, priceRemindedAt: now }, sendPriceReminder).catch(failed(r.code))) done.reminded++; }
    else if (await tell(r, where, { priceSmsAt: now }, send.ready ?? sendPriceReady).catch(failed(r.code))) done.ready++;
  }

  // an open page asks every 15 seconds, so after 30 it has seen it; an hour later the message would be old news
  const taken = { status: { in: ACTIVE }, isSample: false, takenSmsAt: null };
  for (const r of await prisma.serviceRequest.findMany({ where: { ...taken, claimedAt: { lte: ago(MIN / 2), gt: ago(60 * MIN) } }, select: ROW })) {
    if (at(r.customerSeenAt) >= at(r.claimedAt)) continue;
    if (await tell(r, { ...taken, claimedAt: r.claimedAt, customerSeenAt: r.customerSeenAt }, { takenSmsAt: now }, sendTaken).catch(failed(r.code))) done.taken++;
  }
  return done;
}

async function tell(r: Row, where: Prisma.ServiceRequestWhereInput, mark: Mark, send: (to: string, code: string) => Promise<boolean>): Promise<boolean> {
  const to = await smsNumber(prisma, r);
  // marked before the send, so a second round skips it; a refused send takes the mark back, a doubtful one doesn't (it may have arrived)
  if (!to || !(await prisma.serviceRequest.updateMany({ where: { id: r.id, ...where }, data: mark })).count) return false;
  try { return await send(to, r.code); }
  catch (e) {
    const before = Object.fromEntries(Object.keys(mark).map((k) => [k, r[k as keyof Mark]]));
    if (!(e instanceof SmsError && e.doubtful)) await prisma.serviceRequest.updateMany({ where: { id: r.id, ...mark }, data: before });
    throw e;
  }
}
