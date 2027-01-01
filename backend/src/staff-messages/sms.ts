import { activeLeave } from "../leave/leave.service.js";
import { sendStaffNotice, SmsError } from "../messaging/messaging.js";
import { prisma } from "../prisma.js";
import { tehranAt, tehranIso } from "../reservations/office-days.js";
import { waitingFor } from "./kinds.js";
import { couldTakeNow, holders, notify, withoutDayOff } from "./notify.js";

const MIN = 60_000;
const OPEN_FOR = 2 * MIN, READ_WITHIN = 5 * MIN, GAP = 15 * MIN, RETRY = 5 * MIN;

/** `before` and `only` are for tests: something that happens between finding the people and sending, and one person instead of all. */
type Hooks = { send?: typeof sendStaffNotice; before?: () => Promise<void>; only?: string };

/**
 * Every minute: one SMS to each worker with new messages who isn't in the panel, or hasn't read them within five minutes there
 * (claude/Poshtiban_PC_Staff_Notifications_Design.md, rules 6 to 11). The SMS only says how many messages wait. Returns how many were sent.
 */
export async function sweepStaffSms(now: Date, { send = sendStaffNotice, before, only }: Hooks = {}): Promise<number> {
  let failed = 0;
  const people = await prisma.staffMessage.findMany({ distinct: ["userId"], select: { userId: true }, where: { userId: only, sms: true, readAt: null, smsAt: null } });
  await before?.();
  let n = 0;
  for (const { userId } of people) {
    if (await tell(userId, now, send).catch((e) => { console.error("Staff messages: an SMS was not handled:", (e as { code?: string })?.code ?? "error"); failed++; return false; })) n++; // the rest still go
  }
  if (failed && failed === people.length) throw new Error("no staff SMS could be handled"); // the job shows as late
  return n;
}

async function tell(userId: string, now: Date, send: typeof sendStaffNotice): Promise<boolean> {
  const since = (t: Date | null | undefined, ms: number) => !!t && now.getTime() - t.getTime() < ms;
  const onLeave = !!(await activeLeave(userId, now));
  const go = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`staff-sms:${userId}`}))`; // two rounds at once: the second sees what the first covered
    // rows of a change that is just being saved are left for the next round
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM staff_message WHERE "userId" = ${userId} AND "readAt" IS NULL ORDER BY id FOR UPDATE SKIP LOCKED`;
    const rows = await tx.staffMessage.findMany({ where: { id: { in: locked.map((r) => r.id) } } });
    const { mine, waiting: live } = await waitingFor(tx, userId, rows);
    const waiting = mine.filter((m) => live.has(m.id));
    const fresh = waiting.filter((m) => m.sms && !m.smsAt && !(m.smsRetryAt && m.smsRetryAt > now));
    if (!fresh.length) return null;
    if (onLeave) { await tx.staffMessage.updateMany({ where: { id: { in: fresh.map((m) => m.id) } }, data: { sms: false } }); return null; }
    const u = await tx.user.findUnique({ where: { id: userId }, select: { phoneNumber: true, phoneNumberVerified: true, staffPanel: true } });
    if (!u?.phoneNumber || !u.phoneNumberVerified) return null;

    const today = tehranIso(now), quiet = now < tehranAt(today, 8) || now >= tehranAt(today, 21), panel = u.staffPanel;
    const lastOf = { urgent: panel?.lastUrgentSmsAt, office: panel?.lastOfficeSmsAt } as Record<string, Date | null | undefined>;
    // written when they were free: by now they may have taken another job or switched to away, or their day off has begun
    const free = !fresh.some((m) => m.kind === "request_new") || (await withoutDayOff(tx, await couldTakeNow(tx, [userId]), now)).length > 0;
    const due = fresh.filter((m) => (m.rush || !quiet) && (free || m.kind !== "request_new")
      && (!since(panel?.lastSeenAt, OPEN_FOR) || !since(m.createdAt, READ_WITHIN) || !!m.smsRetryAt) // its own waiting time is over (fresh, above)
      && (!since(panel?.lastSmsAt, GAP) || (m.rush && !since(lastOf[m.rush], GAP))));
    if (!due.length) return null;

    // stamped before the send: a crash in between loses an SMS, never doubles one
    const covered = waiting.filter((m) => !m.smsAt).map((m) => m.id);
    await tx.staffMessage.updateMany({ where: { id: { in: covered } }, data: { smsAt: now } });
    const times = { lastSmsAt: now, ...(due.some((m) => m.rush === "urgent") ? { lastUrgentSmsAt: now } : {}), ...(due.some((m) => m.rush === "office") ? { lastOfficeSmsAt: now } : {}) };
    await tx.staffPanel.upsert({ where: { userId }, create: { userId, ...times }, update: times });
    return { to: u.phoneNumber, count: waiting.length, covered, before: { lastSmsAt: panel?.lastSmsAt ?? null, lastUrgentSmsAt: panel?.lastUrgentSmsAt ?? null, lastOfficeSmsAt: panel?.lastOfficeSmsAt ?? null } };
  });
  if (!go || go.count < 1) return false; // the owner's rule: 0 messages, no SMS
  try { return await send(go.to, go.count.toLocaleString("fa-IR")); }
  catch (e) {
    if (!(e instanceof SmsError)) throw e;
    if (e.doubtful) return false; // it may have arrived
    // refused: once more in five minutes, and it doesn't count for the 15 minutes
    await prisma.$transaction([
      prisma.staffMessage.updateMany({ where: { id: { in: go.covered }, smsAt: now, smsTries: 0 }, data: { smsAt: null, smsTries: 1, smsRetryAt: new Date(now.getTime() + RETRY) } }),
      prisma.staffPanel.updateMany({ where: { userId, lastSmsAt: now }, data: go.before }),
    ]);
    return false;
  }
}

/** Ten minutes in the queue and nobody took it: those who assign requests hear it once. Requests from before yesterday are left out, so a first start sends no flood. */
export async function sweepStalled(now: Date): Promise<number> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('staff-stalled'))`; // two servers at once: once
    const rows = await tx.$queryRaw<{ id: string; code: string; urgent: boolean }[]>`
      SELECT r.id, r.code, COALESCE(r."urgentUntil" > ${now}, false) AS urgent FROM service_request r
      WHERE r.status::text IN ('new', 'escalated') AND NOT r."isSample" AND NOT EXISTS (SELECT 1 FROM staff_message m WHERE m.target = r.id AND m.kind = 'request_stalled')
        AND (SELECT max(e."createdAt") FROM request_event e WHERE e."requestId" = r.id AND e."toStatus" = r.status AND e."fromStatus" IS DISTINCT FROM e."toStatus")
          BETWEEN ${new Date(now.getTime() - 24 * 60 * MIN)} AND ${new Date(now.getTime() - 10 * MIN)}`;
    if (!rows.length) return 0;
    const to = await holders(tx, "requests.assign");
    for (const r of rows) await notify(tx, "request_stalled", r.id, to, { code: r.code, rush: r.urgent ? "urgent" : null });
    return rows.length;
  });
}
