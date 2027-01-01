import { randomUUID } from "node:crypto";
import { Prisma, type ServiceRequest } from "../generated/prisma/client.js";
import { decide, type Person } from "../policy/engine.js";
import { actionsOf, isManager } from "../policy/jobs.js";
import { loadEnv } from "../policy/load.js";
import { type Action, RULES } from "../policy/rules.js";
import { ACTIVE } from "../requests/rules.js";
import { tehranWeekday } from "../reservations/office-days.js";
import { overDebtLimit } from "../wallet/wallet.js";
import { type Db, type Kind, staffPeople } from "./kinds.js";

type Options = { by?: string | null; code?: string; count?: number; sms?: boolean; rush?: "urgent" | "office" | null; /** No SMS before then; while an earlier one still waits for its SMS, its time stays. */ smsAfter?: Date };

/**
 * A message to each of these workers, inside the transaction of the change it is about, so a change that fails leaves none.
 * One row per person, kind and target: the same thing happening again renews it (unread, and its SMS may go again).
 */
export async function notify(tx: Db, kind: Kind, target: string, to: readonly string[], o: Options = {}): Promise<void> {
  const people = [...new Set(to)].filter((id) => id !== o.by).sort(); // sorted: two changes at once take the rows in the same order
  if (!people.length) return;
  const now = new Date();
  // the join leaves out an account that was deleted meanwhile
  await tx.$executeRaw`
    INSERT INTO staff_message (id, "userId", kind, target, code, count, rush, sms, "smsRetryAt", "createdAt")
    SELECT v.id, v."userId", ${kind}, ${target}, ${o.code ?? null}, ${o.count ?? null}::int, ${o.rush ?? null}, ${o.sms ?? true}, ${o.smsAfter ?? null}::timestamp, ${now}
    FROM (VALUES ${Prisma.join(people.map((p) => Prisma.sql`(${randomUUID()}, ${p})`))}) AS v (id, "userId") JOIN "user" u ON u.id = v."userId" ORDER BY v."userId"
    ON CONFLICT ("userId", kind, target) DO UPDATE SET code = EXCLUDED.code, count = EXCLUDED.count, rush = EXCLUDED.rush, sms = EXCLUDED.sms, "createdAt" = EXCLUDED."createdAt",
      "readAt" = NULL, "smsAt" = NULL, "smsTries" = 0,
      "smsRetryAt" = CASE WHEN EXCLUDED."smsRetryAt" IS NOT NULL AND staff_message."readAt" IS NULL AND staff_message."smsAt" IS NULL THEN LEAST(staff_message."smsRetryAt", EXCLUDED."smsRetryAt") ELSE EXCLUDED."smsRetryAt" END`;
}

/** Staff who may do `action` on `record`, without `except`: those who have the job by name; a department manager only when nobody has it, an admin only when no manager can. */
export async function holders(tx: Db, action: Action, record?: Record<string, unknown>, except: readonly (string | null)[] = []): Promise<string[]> {
  for (const tier of await able(tx, action, record)) {
    const ids = tier.filter((id) => !except.includes(id));
    if (ids.length) return ids;
  }
  return [];
}
async function able(tx: Db, action: Action, record?: Record<string, unknown>): Promise<[named: string[], managers: string[], admins: string[]]> {
  const env = await loadEnv(tx), people = await staffPeople(tx);
  const may = (as: (p: Person) => Pick<Person, "admin" | "actions">) => people.filter((p) => decide(RULES, { person: { ...p, ...as(p) }, action, record, env }).allowed).map((p) => p.id);
  return [may((p) => ({ admin: false, actions: actionsOf(p.jobs.filter((j) => !isManager(j))) })), may((p) => ({ admin: false, actions: p.actions })), may((p) => p)];
}

type Row = Pick<ServiceRequest, "id" | "customerId" | "code" | "type" | "status" | "assigneeId" | "appointmentAt" | "urgentUntil">;
const QUEUE = ["new", "escalated"];
const SMS_SEEN_HOURS = 12;

/** A request waits for a technician: everyone who may take it, and for an in-person one also those who assign visits. */
async function queued(tx: Db, r: Row, by: string | null, leaving: string | null): Promise<void> {
  const techs = await tx.$queryRaw<{ id: string }[]>`SELECT u.id FROM "user" u JOIN technician_application a ON a."userId" = u.id AND a.status = 'approved' LEFT JOIN technician_profile p ON p."userId" = u.id
    WHERE u.role = 'technician' AND u.banned IS NOT TRUE AND (${r.type === "remote"} OR p."onSite") AND (${r.status === "new"} OR u."isSenior")`;
  const [named, managers, admins] = await able(tx, "requests.work"), except = [leaving, by, r.customerId]; // the one it was taken from hears that instead; nobody takes their own
  const others = (ids: string[]) => ids.filter((id) => !except.includes(id));
  const to = [others([...techs.map((t) => t.id), ...named]), others(managers), others(admins)].find((ids) => ids.length) ?? [];
  // an SMS only for those who could take it now: switched to available, here lately, no job in hand, not over the debt limit, not on their day off
  const ready = await withoutDayOff(tx, await couldTakeNow(tx, to, new Date(Date.now() - SMS_SEEN_HOURS * 3_600_000)), new Date());
  const o = { by, code: r.code, rush: r.urgentUntil && r.urgentUntil > new Date() ? "urgent" as const : null };
  // one message for a person with both jobs: as the one who assigns visits they have to act even when they can't take it themselves
  const city = r.type === "onsite" ? await holders(tx, "onsite.assign", undefined, except) : [];
  await notify(tx, "request_new", r.id, ready.filter((id) => !city.includes(id)), o);
  await notify(tx, "request_new", r.id, to.filter((id) => !ready.includes(id) && !city.includes(id)), { ...o, sms: false });
  await notify(tx, "onsite_waiting", r.id, city, o);
}
/** Of these people, who could take a request at this moment: switched to available, no job in hand, not over the debt limit. */
export async function couldTakeNow(db: Db, ids: string[], seenAfter = new Date(0)): Promise<string[]> {
  const near = await db.$queryRaw<{ id: string }[]>`SELECT p."userId" AS id FROM technician_presence p WHERE p."userId" = ANY(${ids}) AND p.available AND p."lastSeenAt" > ${seenAfter}
    AND NOT EXISTS (SELECT 1 FROM service_request s WHERE s."assigneeId" = p."userId" AND s.status::text = ANY(${ACTIVE}))`;
  const ready: string[] = [];
  for (const { id } of near) if (!(await overDebtLimit(db, id))) ready.push(id);
  return ready;
}

/** Of these people, those who have no day off at that moment (Tehran). Only a technician has days off. */
export async function withoutDayOff(db: Db, ids: string[], at: Date): Promise<string[]> {
  const off = await db.$queryRaw<{ id: string }[]>`SELECT p."userId" AS id FROM technician_profile p JOIN "user" u ON u.id = p."userId" AND u.role = 'technician' WHERE p."userId" = ANY(${ids}) AND ${tehranWeekday(at)}::int = ANY(p."daysOff")`;
  return ids.filter((id) => !off.some((o) => o.id === id));
}

/** Tells whom a change of a request concerns, from what it was (null: just created) and what it is now. `by`: who did it, they get nothing. */
export async function tellMoved(tx: Db, was: Row | null, now: Row, by: string | null, byCustomer = false): Promise<void> {
  const old = was?.assigneeId ?? null, tech = now.assigneeId, o = { by, code: now.code };
  if (old && ACTIVE.includes(was!.status) && !(tech === old && ACTIVE.includes(now.status))) await tx.technicianPresence.updateMany({ where: { userId: old }, data: { freeSince: new Date() } });
  // older news about the same request that this change has made untrue
  await tx.staffMessage.updateMany({ where: { kind: "request_new", target: now.id, userId: { in: [old, tech].filter((x) => x !== null) }, readAt: null }, data: { readAt: new Date() } });
  if (tech !== old || was?.appointmentAt?.getTime() !== now.appointmentAt?.getTime()) await tx.staffMessage.deleteMany({ where: { kind: "visit_stuck", target: now.id } });
  if (tech && tech !== old) await tx.staffMessage.deleteMany({ where: { kind: "taken_away", target: now.id, userId: tech } });
  // also when it moves from one queue to the other: other people may take it
  if (QUEUE.includes(now.status) && !(was && QUEUE.includes(was.status) && was.type === now.type)) await queued(tx, now, by, old);
  if (old && old !== tech) await notify(tx, "taken_away", now.id, [old], o);
  if (!tech) return;
  if (tech !== old) return notify(tx, "assigned", now.id, [tech], o);
  if ((now.status === "cancelled" || now.status === "resolved") && was?.status !== now.status) return notify(tx, byCustomer ? "customer_cancelled" : "taken_away", now.id, [tech], o);
  if (was?.appointmentAt?.getTime() !== now.appointmentAt?.getTime()) await notify(tx, "visit_changed", now.id, [tech], o);
}
