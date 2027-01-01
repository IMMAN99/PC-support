import type { Prisma } from "../generated/prisma/client.js";
import { sendPriceReady, sendPriceReminder, sendTaken, SmsError } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { smsNumber } from "../requests/handover.js";
import { ACTIVE } from "../requests/rules.js";
import { isNight } from "../wallet/earnings.js";
import { QUOTE_OPEN_STATUSES } from "./jobs.js";

const MIN = 60_000, DAY = 86_400_000, RETRY = 5 * MIN, GAP = 30 * MIN;
/** At most this many messages a round, so many at once: a provider that hangs (10 seconds each) ends the round in time. */
const PER_ROUND = 100, AT_ONCE = 10;
const at = (d: Date | null) => d?.getTime() ?? 0;
const ROW = { id: true, code: true, updatedAt: true, customerId: true, customerPhone: true, customerSeenAt: true, priceSmsAt: true, priceRemindedAt: true, takenSmsAt: true, smsFailedAt: true, claimedAt: true } as const;
type Row = Prisma.ServiceRequestGetPayload<{ select: typeof ROW }>;
type Send = (to: string, code: string) => Promise<boolean>;
type Done = { ready: number; reminded: number; taken: number };
interface Message { kind: keyof Done; r: Row; where: Prisma.ServiceRequestWhereInput; mark: { priceSmsAt?: Date; priceRemindedAt?: Date; takenSmsAt?: Date }; send: Send; last: boolean }

/**
 * Every minute, to a customer who isn't on the request's page: a price nobody saw for two minutes (any hour, half an hour between two), one reminder
 * when it is a day old (9:00 to 21:00 in Tehran), and once that a technician took a remote request. A price older than three days is left alone.
 * `send` is for tests.
 */
export async function sweepCustomerSms(now: Date, send: { ready?: Send; reminder?: Send; taken?: Send } = {}): Promise<Done> {
  const day = !isNight(now, 21, 9), ago = (ms: number) => new Date(now.getTime() - ms), messages: Message[] = [];
  const open = { isSample: false, NOT: { customer: { banned: true, OR: [{ banExpires: null }, { banExpires: { gt: now } }] } } } satisfies Prisma.ServiceRequestWhereInput;
  /** That message was refused, and its second try is due. The second one gets another mark, so there is no third. */
  const again = (r: Row, mark: Date | null) => !!mark && at(mark) === at(r.smsFailedAt) && at(mark) <= now.getTime() - RETRY;

  const priced = { ...open, status: { in: [...QUOTE_OPEN_STATUSES] } };
  const waiting = { kind: "job", status: "sent", updatedAt: { lte: ago(2 * MIN), gt: ago(3 * DAY) } } as const; // updatedAt of a sent price: when it was sent
  const rows = await prisma.serviceRequest.findMany({ where: { ...priced, quotes: { some: waiting } }, orderBy: { createdAt: "asc" }, select: { ...ROW, quotes: { where: { kind: "job", status: "sent" }, select: { id: true, updatedAt: true } } } });
  for (const r of rows) {
    const seen = at(r.customerSeenAt), told = at(r.priceSmsAt), reminded = at(r.priceRemindedAt), old = (q: { updatedAt: Date }) => now.getTime() - at(q.updatedAt);
    const late = r.quotes.filter((q) => day && old(q) >= DAY && old(q) < 3 * DAY && (at(q.updatedAt) > reminded || again(r, r.priceRemindedAt)));
    const fresh = r.quotes.filter((q) => old(q) >= 2 * MIN && old(q) < DAY && at(q.updatedAt) > seen);
    const stands = told > seen && r.quotes.some((q) => at(q.updatedAt) <= told); // the last SMS still waits for a look at the page
    const due = late.length ? late : again(r, r.priceSmsAt) ? fresh.filter((q) => at(q.updatedAt) <= told) : stands || now.getTime() - told < GAP ? [] : fresh;
    if (!due.length) continue;
    const where = { ...priced, quotes: { some: { id: { in: due.map((q) => q.id) }, status: "sent" as const } } };
    messages.push(late.length ? { kind: "reminded", r, where, mark: { priceSmsAt: now, priceRemindedAt: now }, send: send.reminder ?? sendPriceReminder, last: again(r, r.priceRemindedAt) }
      : { kind: "ready", r, where, mark: { priceSmsAt: now }, send: send.ready ?? sendPriceReady, last: again(r, r.priceSmsAt) });
  }

  // an open page asks every 15 seconds, so after 30 it has seen it; an hour later the message would be old news. A visit has its own SMS.
  const taken = { ...open, type: "remote" as const, status: { in: ACTIVE } };
  for (const r of await prisma.serviceRequest.findMany({ where: { ...taken, claimedAt: { lte: ago(MIN / 2), gt: ago(60 * MIN) } }, orderBy: { claimedAt: "asc" }, select: ROW })) {
    const last = again(r, r.takenSmsAt);
    if ((!r.takenSmsAt || last) && at(r.customerSeenAt) < at(r.claimedAt)) messages.push({ kind: "taken", r, where: taken, mark: { takenSmsAt: now }, send: send.taken ?? sendTaken, last });
  }

  const done: Done = { ready: 0, reminded: 0, taken: 0 }, go = messages.slice(0, PER_ROUND); // the others next round
  for (let i = 0; i < go.length; i += AT_ONCE) await Promise.all(go.slice(i, i + AT_ONCE).map(async (m) => {
    try { if (await tell(m, now)) done[m.kind]++; }
    catch (e) { console.error(`Customer SMS for ${m.r.code} not sent:`, (e as { code?: string })?.code ?? "error"); } // the rest still go
  }));
  return done;
}

async function tell({ r, where, mark, send, last }: Message, now: Date): Promise<boolean> {
  const to = await smsNumber(prisma, r);
  // Marked before the send, so a second round skips it, and only if nothing changed since it was read: answered, taken back, seen or told meanwhile sends nothing.
  // updatedAt is written back as it was: nothing about the request changed.
  const { updatedAt, customerSeenAt, priceSmsAt, priceRemindedAt, takenSmsAt } = r;
  if (!to || !(await prisma.serviceRequest.updateMany({ where: { id: r.id, ...where, updatedAt, customerSeenAt, priceSmsAt, priceRemindedAt, takenSmsAt }, data: { ...mark, updatedAt } })).count) return false;
  try { return await send(to, r.code); }
  catch (e) {
    // refused: one more try in five minutes (`again`); a doubtful one may have arrived
    if (!last && !(e instanceof SmsError && e.doubtful)) await prisma.$executeRaw`UPDATE service_request SET "smsFailedAt" = ${now} WHERE id = ${r.id}`;
    throw e;
  }
}
