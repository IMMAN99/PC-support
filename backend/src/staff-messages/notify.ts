import { randomUUID } from "node:crypto";
import { Prisma, type ServiceRequest } from "../generated/prisma/client.js";
import { decide, type StaffRole } from "../policy/engine.js";
import { loadEnv } from "../policy/load.js";
import { type Action, RULES } from "../policy/rules.js";
import { ACTIVE } from "../requests/rules.js";
import { overDebtLimit } from "../wallet/wallet.js";
import { type Db, type Kind, staffPeople } from "./kinds.js";

type Options = { by?: string | null; code?: string; count?: number; sms?: boolean; rush?: "urgent" | "office" | null };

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
    INSERT INTO staff_message (id, "userId", kind, target, code, count, rush, sms, "createdAt")
    SELECT v.id, v."userId", ${kind}, ${target}, ${o.code ?? null}, ${o.count ?? null}::int, ${o.rush ?? null}, ${o.sms ?? true}, ${now}
    FROM (VALUES ${Prisma.join(people.map((p) => Prisma.sql`(${randomUUID()}, ${p})`))}) AS v (id, "userId") JOIN "user" u ON u.id = v."userId" ORDER BY v."userId"
    ON CONFLICT ("userId", kind, target) DO UPDATE SET code = EXCLUDED.code, count = EXCLUDED.count, rush = EXCLUDED.rush, sms = EXCLUDED.sms, "createdAt" = EXCLUDED."createdAt",
      "readAt" = NULL, "smsAt" = NULL, "smsTries" = 0, "smsRetryAt" = NULL`;
}

/** Staff who may do `action` on `record` by their own role (`role`: only that role). The managing director may do everything, so gets it only when nobody else can. */
export async function holders(tx: Db, action: Action, record?: Record<string, unknown>, role?: StaffRole): Promise<string[]> {
  const { own, md } = await able(tx, action, record);
  const mine = role ? own.filter((p) => p.roles.includes(role)) : own;
  return (mine.length ? mine : md).map((p) => p.id);
}
async function able(tx: Db, action: Action, record?: Record<string, unknown>) {
  const env = await loadEnv(tx), people = await staffPeople(tx);
  const may = (p: (typeof people)[number], roles: StaffRole[]) => decide(RULES, { person: { ...p, roles }, action, record, env }).allowed;
  return { own: people.filter((p) => may(p, p.roles.filter((r) => r !== "md"))), md: people.filter((p) => p.roles.includes("md") && may(p, p.roles)) };
}

type Row = Pick<ServiceRequest, "id" | "code" | "type" | "status" | "assigneeId" | "appointmentAt" | "urgentUntil">;
const QUEUE = ["new", "escalated"];
const SMS_SEEN_HOURS = 12;

/** A request waits for a technician: everyone who may take it, and for an in-person one also the city lead. */
async function queued(tx: Db, r: Row, by: string | null, leaving: string | null): Promise<void> {
  const techs = await tx.$queryRaw<{ id: string }[]>`SELECT u.id FROM "user" u JOIN technician_application a ON a."userId" = u.id AND a.status = 'approved' LEFT JOIN technician_profile p ON p."userId" = u.id
    WHERE u.role = 'technician' AND u.banned IS NOT TRUE AND (${r.type === "remote"} OR p."onSite") AND (${r.status === "new"} OR u."isSenior")`;
  const { own, md } = await able(tx, "requests.work");
  const could = [...techs.map((t) => t.id), ...own.map((p) => p.id)], to = could.length ? could : md.map((p) => p.id);
  // an SMS only for those who could take it now: switched to available, here lately, no job in hand, not over the debt limit
  const near = await tx.$queryRaw<{ id: string }[]>`SELECT p."userId" AS id FROM technician_presence p WHERE p."userId" = ANY(${to}) AND p.available AND p."lastSeenAt" > ${new Date(Date.now() - SMS_SEEN_HOURS * 3_600_000)}
    AND NOT EXISTS (SELECT 1 FROM service_request s WHERE s."assigneeId" = p."userId" AND s.status::text = ANY(${ACTIVE}))`;
  const ready: string[] = [];
  for (const { id } of near) if (!(await overDebtLimit(tx, id))) ready.push(id);
  const o = { by, code: r.code, rush: r.urgentUntil && r.urgentUntil > new Date() ? "urgent" as const : null };
  const told = (ids: string[]) => ids.filter((id) => id !== leaving); // they hear that it was taken from them
  await notify(tx, "request_new", r.id, told(ready), o);
  await notify(tx, "request_new", r.id, told(to.filter((id) => !ready.includes(id))), { ...o, sms: false });
  if (r.type === "onsite") await notify(tx, "onsite_waiting", r.id, (await holders(tx, "onsite.assign")).filter((id) => !to.includes(id)), o);
}

/** Tells whom a change of a request concerns, from what it was (null: just created) and what it is now. `by`: who did it, they get nothing. */
export async function tellMoved(tx: Db, was: Row | null, now: Row, by: string | null, byCustomer = false): Promise<void> {
  const old = was?.assigneeId ?? null, tech = now.assigneeId, o = { by, code: now.code };
  if (QUEUE.includes(now.status) && !(was && QUEUE.includes(was.status))) await queued(tx, now, by, old);
  if (old && old !== tech) await notify(tx, "taken_away", now.id, [old], o);
  if (!tech) return;
  if (tech !== old) return notify(tx, "assigned", now.id, [tech], o);
  if ((now.status === "cancelled" || now.status === "resolved") && was?.status !== now.status) return notify(tx, byCustomer ? "customer_cancelled" : "taken_away", now.id, [tech], o);
  if (was?.appointmentAt?.getTime() !== now.appointmentAt?.getTime()) await notify(tx, "visit_changed", now.id, [tech], o);
}
