import { BadRequestException, ConflictException, HttpException, HttpStatus, NotFoundException } from "@nestjs/common";
import { prisma } from "../prisma.js";
import type { RequestActor } from "../requests/moves.js";
import { ACTIVE } from "../requests/rules.js";
import { holders, notify } from "../staff-messages/notify.js";
import { techActor } from "../technicians/tech-work.js";
import { overDebtLimit } from "../wallet/wallet.js";

/** One thread per technician; everybody in the office with the job `team.contact` is the same other side. */
export type Side = "office" | "technician";
const PAGE = 30, PER_MINUTE = 30, MAX_LETTERS = 1000, SMS_AFTER = 5 * 60_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const REQUEST = { id: true, code: true, type: true, status: true, assigneeId: true, customerId: true } as const;
type Asked = { id: string; code: string; type: string; status: string; assigneeId: string | null; customerId: string | null };

/** Somebody who is or was an approved technician; `canWrite`: still works. */
async function threadOf(technicianId: string) {
  const [u, app] = await Promise.all([prisma.user.findUnique({ where: { id: technicianId }, select: { name: true, role: true, banned: true } }),
    prisma.technicianApplication.findUnique({ where: { userId: technicianId }, select: { status: true } })]);
  if (!u || !app || !["approved", "suspended", "revoked"].includes(app.status)) throw new NotFoundException("THREAD_NOT_FOUND");
  return { name: u.name, canWrite: u.role === "technician" && !u.banned && app.status === "approved" };
}

/** In this technician's queue, as GET /queue shows it. */
const inQueue = (r: Pick<Asked, "status" | "type">, me: RequestActor) => (r.status === "new" || (r.status === "escalated" && !!me.isSenior)) && (r.type === "remote" || !!me.onSite);

/** The technician reads only what the queue or their own work shows them anyway; the claim itself asks every rule again. */
async function forTechnician(asked: Asked[], technicianId: string) {
  if (!asked.length) return () => null;
  const me = await techActor(technicianId, "technician"), waits = asked.some((r) => inQueue(r, me));
  const may = waits && !(await prisma.serviceRequest.count({ where: { assigneeId: technicianId, status: { in: ACTIVE } } })) && !(await overDebtLimit(prisma, technicianId));
  return (r: Asked) => {
    const mine = r.assigneeId === technicianId;
    return mine || inQueue(r, me) ? { id: r.id, code: r.code, type: r.type, mine, take: !mine && may && r.customerId !== technicianId } : { gone: true };
  };
}

/** A page of the thread, newest last; what this side reads here counts as seen, and the thread as open (kinds.ts). */
export async function read(technicianId: string, side: Side, rawBefore?: string) {
  const thread = await threadOf(technicianId), now = new Date(), before = rawBefore === undefined ? undefined : Number(rawBefore);
  if (before !== undefined && (!/^\d{1,10}$/.test(rawBefore!) || before > 2_147_483_647)) throw new BadRequestException("INVALID_QUERY");
  const found = await prisma.teamMessage.findMany({ where: { technicianId, ...(before === undefined ? {} : { id: { lt: before } }) }, orderBy: { id: "desc" }, take: PAGE + 1,
    include: { author: { select: { name: true } }, request: { select: REQUEST } } });
  const rows = found.slice(0, PAGE).reverse(), fromOffice = side === "technician"; // the other side's messages
  const open = side === "office" ? { officeOpenAt: now } : { technicianOpenAt: now };
  await prisma.teamThread.upsert({ where: { technicianId }, create: { technicianId, ...open }, update: open });
  if (rows.length) {
    // up to the newest one shown here, also those further up that weren't loaded; not one that came in since
    const { count } = await prisma.teamMessage.updateMany({ where: { technicianId, fromOffice, seenAt: null, OR: [{ id: { in: rows.map((m) => m.id) } }, { id: { lt: rows[0]!.id } }] }, data: { seenAt: now } });
    if (count) await prisma.$executeRaw`UPDATE staff_message SET "readAt" = ${now} WHERE kind = ${fromOffice ? "team_message" : "team_reply"} AND target = ${technicianId} AND "readAt" IS NULL AND "createdAt" <= ${now}
      AND NOT EXISTS (SELECT 1 FROM team_message m WHERE m."technicianId" = ${technicianId} AND m."fromOffice" = ${fromOffice} AND m."seenAt" IS NULL)`;
  }
  const shown = side === "technician" ? await forTechnician(rows.flatMap((m) => m.request ?? []), technicianId) : ({ id, code, type }: Asked) => ({ id, code, type });
  return { ...(side === "office" ? { name: thread.name } : {}), canWrite: thread.canWrite, more: found.length > PAGE,
    messages: rows.map((m) => ({ id: m.id, mine: m.fromOffice !== fromOffice, body: m.body, createdAt: m.createdAt, ...(m.fromOffice !== fromOffice ? { seen: !!m.seenAt } : {}),
      ...(side === "office" ? { author: m.author?.name ?? null } : {}), request: m.request ? shown(m.request) : null })) };
}

/** What waits in this technician's queue: code and kind, for the office to put on a message. */
export async function waitingRequests(technicianId: string) {
  if (!(await threadOf(technicianId)).canWrite) return [];
  const me = await techActor(technicianId, "technician");
  const rows = await prisma.serviceRequest.findMany({ where: { status: { in: ["new", "escalated"] } }, orderBy: { createdAt: "asc" }, take: 200, select: { id: true, code: true, type: true, status: true } });
  return rows.filter((r) => inQueue(r, me)).map(({ id, code, type }) => ({ id, code, type }));
}

/** `key`: one random key per message the page writes, sent again with a retry, so a double press or a lost answer sends once. */
export async function send(technicianId: string, side: Side, authorId: string, b: { body?: unknown; key?: unknown; requestId?: unknown }) {
  await threadOf(technicianId);
  const body = typeof b.body === "string" ? b.body.trim() : "";
  if (!/[^\s\p{C}]/u.test(body) || body.length > MAX_LETTERS) throw new BadRequestException("MESSAGE_LENGTH");
  if (typeof b.key !== "string" || !UUID.test(b.key)) throw new BadRequestException("INVALID_KEY");
  const requestId = side === "office" ? b.requestId ?? null : null, clientKey = b.key;
  if (requestId !== null && typeof requestId !== "string") throw new BadRequestException("INVALID_REQUEST");
  if (requestId && !await prisma.serviceRequest.count({ where: { id: requestId } })) throw new NotFoundException("REQUEST_NOT_FOUND");
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`team-send:${authorId}`}))`; // one at a time per person: the key and the limit hold for two at once
    const sent = await tx.teamMessage.findUnique({ where: { technicianId_authorId_clientKey: { technicianId, authorId, clientKey } }, select: { id: true } });
    if (sent) return sent;
    const [works] = await tx.$queryRaw<{ id: string }[]>`SELECT u.id FROM technician_application a JOIN "user" u ON u.id = a."userId" WHERE u.id = ${technicianId} AND a.status = 'approved' AND u.role = 'technician' AND u.banned IS NOT TRUE FOR SHARE`;
    if (!works) throw new ConflictException("THREAD_CLOSED"); // being stopped at this moment: this waits for it
    if (await tx.teamMessage.count({ where: { authorId, createdAt: { gt: new Date(Date.now() - 60_000) } } }) >= PER_MINUTE) throw new HttpException("TOO_MANY_MESSAGES", HttpStatus.TOO_MANY_REQUESTS);
    const row = await tx.teamMessage.create({ data: { technicianId, authorId, fromOffice: side === "office", body, requestId, clientKey }, select: { id: true } });
    const smsAfter = new Date(Date.now() + SMS_AFTER);
    if (side === "office") await notify(tx, "team_message", technicianId, [technicianId], { smsAfter });
    else {
      // whoever wrote last waits for the answer, also an admin who isn't among those with the job by name; the bell asks their right again
      const last = await tx.teamMessage.findFirst({ where: { technicianId, fromOffice: true, authorId: { not: null } }, orderBy: { id: "desc" }, select: { authorId: true } });
      await notify(tx, "team_reply", technicianId, [...await holders(tx, "team.contact"), ...(last ? [last.authorId!] : [])], { smsAfter });
    }
    return row;
  });
}
