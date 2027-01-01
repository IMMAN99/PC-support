import { config } from "../config.js";
import { prisma } from "../prisma.js";
import { ACTIVE } from "../requests/rules.js";
import { waitingFor } from "../staff-messages/kinds.js";
import { withoutDayOff } from "../staff-messages/notify.js";
import { overDebtLimit } from "../wallet/wallet.js";

const MIN = 60_000;
/** Looked at for five minutes after they pass, so a late round misses none; later nobody can say any more who was there. */
const WAITED = 5 * MIN, LOOK_UNTIL = 10 * MIN;

/**
 * Every minute: marks the alerts about a new request that came to a free person while the request then waited five minutes ("not taken today" on the team page; a fact, no penalty).
 * Free for the whole time: `freeSince` is from before the alert and the dashboard is still here. Who left just after the five minutes may be missed, never the other way round.
 * Two servers at once write the same mark. Returns how many were marked.
 */
export async function sweepNotTaken(now: Date): Promise<number> {
  const back = (ms: number) => new Date(now.getTime() - ms);
  const found = await prisma.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM staff_message m
    JOIN service_request r ON r.id = m.target AND NOT r."isSample"
    JOIN technician_presence p ON p."userId" = m."userId" AND p.available AND p."lastSeenAt" >= ${back(config.presenceFreshSeconds * 1000)} AND p."freeSince" <= m."createdAt"
    WHERE m.kind = 'request_new' AND m."createdAt" > ${back(LOOK_UNTIL)} AND m."createdAt" <= ${back(WAITED)} AND m."notTakenAt" IS DISTINCT FROM m."createdAt"
      AND NOT EXISTS (SELECT 1 FROM request_event e WHERE e."requestId" = r.id AND e."fromStatus" IS DISTINCT FROM e."toStatus"
        AND e."createdAt" > m."createdAt" AND e."createdAt" <= m."createdAt" + interval '5 minutes')
      AND NOT EXISTS (SELECT 1 FROM service_request s WHERE s."assigneeId" = m."userId" AND s.status::text = ANY(${ACTIVE}) AND (s."claimedAt" IS NULL OR s."claimedAt" <= m."createdAt" + interval '5 minutes'))
      AND NOT EXISTS (SELECT 1 FROM leave_request l WHERE l."technicianId" = m."userId" AND l.status = 'approved'
        AND l."startsAt" <= m."createdAt" + interval '5 minutes' AND COALESCE(l."endedAt", l."startsAt" + make_interval(hours => l.hours)) > m."createdAt")`;
  const rows = await prisma.staffMessage.findMany({ where: { id: { in: found.map((f) => f.id) } } });
  let n = 0;
  for (const userId of new Set(rows.map((m) => m.userId))) {
    const { mine } = await waitingFor(prisma, userId, rows.filter((m) => m.userId === userId)); // none when they may not take requests any more
    if (!mine.length || await overDebtLimit(prisma, userId)) continue;
    for (const m of mine) {
      if (!(await withoutDayOff(prisma, [userId], m.createdAt)).length) continue;
      n += (await prisma.staffMessage.updateMany({ where: { id: m.id, createdAt: m.createdAt }, data: { notTakenAt: m.createdAt } })).count; // renewed meanwhile: a new alert, with its own five minutes
    }
  }
  return n;
}
