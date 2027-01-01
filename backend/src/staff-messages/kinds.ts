import type { Prisma, StaffMessage } from "../generated/prisma/client.js";
import { decide, type Person } from "../policy/engine.js";
import { ACCESS, accessOf, loadEnv } from "../policy/load.js";
import { type Action, RULES } from "../policy/rules.js";
import { CAN_WORK } from "../auth/can-work.js";
import type { prisma } from "../prisma.js";
import { endOf } from "../leave/leave.service.js";
import { OPEN } from "../requests/rules.js";
import { addDays, OFFICE, tehranAt } from "../reservations/office-days.js";

export type Db = Prisma.TransactionClient | typeof prisma;
type Reader = { id: string; staff: boolean; senior: boolean };
type Rule = {
  /** Which targets still have work for this reader. Left out: a message only for information, done when read. */
  waits?: (db: Db, targets: string[], who: Reader) => Promise<string[]>;
  /** Staff need this right to see it; left out: it is about the reader's own job. */
  needs?: Action;
  link: (target: string, staff: boolean) => string;
};

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const requests = (where: (who: Reader) => Prisma.ServiceRequestWhereInput) => async (db: Db, targets: string[], who: Reader) =>
  ids(await db.serviceRequest.findMany({ where: { id: { in: targets }, ...where(who) }, select: { id: true } }));
const queuePage = (_t: string, staff: boolean) => (staff ? "/dashboard/office/work" : "/dashboard/tech");
const requestPage = (t: string, staff: boolean) => `${staff ? "/dashboard/office" : "/dashboard/tech"}/requests/${t}`;
const page = (path: string) => () => path;

const WAITING: Prisma.ServiceRequestWhereInput = { status: { in: ["new", "escalated"] } };
/** News about a job is of use only while the job is the reader's. */
const ownJob: Rule = { waits: requests((who) => ({ assigneeId: who.id, status: { in: OPEN } })), link: requestPage };
const office = { needs: "reservations.handle", link: page("/dashboard/office/reservations") } as const;
const cashout = (status: "requested" | "prepared" | "approved", needs: Action): Rule =>
  ({ needs, link: page("/dashboard/office/cashouts"), waits: async (db, t) => ids(await db.cashout.findMany({ where: { id: { in: t }, status }, select: { id: true } })) });
const payout = (status: "requested" | "prepared" | "approved", needs: Action): Rule =>
  ({ needs, link: page("/dashboard/office/payouts"), waits: async (db, t) => ids(await db.techPayout.findMany({ where: { id: { in: t }, status }, select: { id: true } })) });

/** An open chat page asks every 5 seconds; two missed in a row: it is closed. */
const CHAT_OPEN = 12_000;
/** Threads with something this side hasn't seen, unless it is reading there right now. */
const unseen = (fromOffice: boolean) => async (db: Db, targets: string[], who: Reader) => {
  const mine = fromOffice ? targets.filter((t) => t === who.id && !who.staff) : targets, since = { gt: new Date(Date.now() - CHAT_OPEN) };
  const open = await db.teamThread.findMany({ where: { technicianId: { in: mine }, ...(fromOffice ? { technicianOpenAt: since } : { officeOpenAt: since }) }, select: { technicianId: true } });
  const rows = await db.teamMessage.findMany({ where: { technicianId: { in: mine, notIn: open.map((t) => t.technicianId) }, fromOffice, seenAt: null }, distinct: ["technicianId"], select: { technicianId: true } });
  return rows.map((r) => r.technicianId);
};

/** Every kind of message to a worker (claude/Poshtiban_PC_Staff_Notifications_Design.md); the portal holds the words (MessageBell.tsx). */
export const KINDS = {
  request_new: { waits: requests((who) => (who.senior ? WAITING : { status: "new" })), link: queuePage },
  assigned: { waits: requests((who) => ({ assigneeId: who.id, status: "assigned" })), link: requestPage },
  visit_changed: ownJob, offer_declined: ownJob, price_accepted: ownJob, price_refused: ownJob, service_added: ownJob, customer_note: ownJob,
  customer_cancelled: { link: requestPage },
  disputed: { link: requestPage },
  taken_away: { link: queuePage },
  request_stalled: { needs: "requests.assign", waits: requests(() => WAITING), link: (t) => requestPage(t, true) },
  onsite_waiting: { needs: "onsite.assign", waits: requests(() => ({ ...WAITING, type: "onsite" })), link: page("/dashboard/office/onsite") },
  visit_stuck: { needs: "onsite.assign", waits: requests(() => ({ status: "appointment_scheduled" })), link: page("/dashboard/office/onsite") },
  office_closed: { ...office, waits: async (db, days) => {
    const at = await db.serviceRequest.findMany({ where: { ...OFFICE, closureAt: { not: null } }, select: { appointmentAt: true } });
    return days.filter((d) => at.some((r) => r.appointmentAt! >= tehranAt(d, 0) && r.appointmentAt! < tehranAt(addDays(d, 1), 0)));
  } },
  office_opened: office,
  day_chosen: { ...office, waits: requests(() => ({ ...OFFICE, appointmentAt: null, lostDay: null })) },
  lost_sms_failed: { ...office, waits: requests(() => ({ lostSmsFailed: true, lostDay: { not: null }, status: { in: OPEN } })) },
  cashout_prepare: cashout("requested", "cashouts.prepare"),
  cashout_approve: cashout("prepared", "cashouts.approve"),
  cashout_pay: cashout("approved", "cashouts.mark_paid"),
  payout_prepare: payout("requested", "payouts.prepare"),
  payout_approve: payout("prepared", "payouts.approve"),
  payout_pay: payout("approved", "payouts.mark_paid"),
  adjustment_approve: { needs: "adjustments.approve", link: page("/dashboard/office/adjustments"),
    waits: async (db, t) => ids(await db.creditAdjustment.findMany({ where: { id: { in: t }, status: "prepared" }, select: { id: true } })) },
  code_start: { needs: "codes.start", link: page("/dashboard/office/codes"),
    waits: async (db, t) => ids(await db.giftCode.findMany({ where: { id: { in: t }, startedAt: null, stoppedAt: null, endsAt: { gt: new Date() } }, select: { id: true } })) },
  dispute_decide: { needs: "disputes.decide", link: page("/dashboard/office/disputes"),
    waits: async (db, t) => ids(await db.dispute.findMany({ where: { id: { in: t }, status: "open" }, select: { id: true } })) },
  team_message: { waits: unseen(true), link: page("/dashboard/tech/messages") },
  team_reply: { needs: "team.contact", waits: unseen(false), link: (t) => `/dashboard/office/team/${t}` },
  owner_skipped: { needs: "audit.read", link: page("/dashboard/office/audit") },
  leave_asked: { needs: "leave.decide", link: page("/dashboard/office/leave"),
    waits: async (db, t) => ids((await db.leaveRequest.findMany({ where: { id: { in: t } } }))
      .filter((l) => l.status === "pending" || (!!l.endRequestedAt && !l.endDecision && endOf(l) > new Date()))) },
} satisfies Record<string, Rule>;
export type Kind = keyof typeof KINDS;
const rules: Partial<Record<string, Rule>> = KINDS;

export const linkOf = (m: { kind: string; target: string }, staff: boolean) => rules[m.kind]?.link(m.target, staff) ?? "/";

/** Unbanned staff with a second way to sign in, as the policy engine sees them. With `db` = a transaction, no second connection is needed. */
export async function staffPeople(db: Db, id?: string): Promise<Person[]> {
  const rows = await db.user.findMany({ where: { ...(id ? { id } : {}), role: "admin", ...CAN_WORK }, select: { id: true, twoFactorEnabled: true, isSenior: true, isOwner: true, phoneNumber: true, phoneNumberVerified: true, ...ACCESS } });
  return rows.map((u) => ({ id: u.id, accountType: "staff", ...accessOf(u), owner: u.isOwner, totp: u.twoFactorEnabled === true, phone: !!u.phoneNumber && u.phoneNumberVerified === true, banned: false, senior: u.isSenior === true, technicianStatus: null, cityId: null }));
}

/** `mine`: the messages this person may still see (none when their work was stopped); `waiting`: those whose work isn't done yet, read or not. */
export async function waitingFor(db: Db, userId: string, rows: StaffMessage[]): Promise<{ staff: boolean; mine: StaffMessage[]; waiting: Set<string> }> {
  const none = { staff: false, mine: [], waiting: new Set<string>() };
  const u = await db.user.findUnique({ where: { id: userId }, select: { role: true, banned: true, isSenior: true } });
  if (!u || u.banned) return none;
  const staff = u.role === "admin";
  let mine = rows.filter((m) => rules[m.kind] && !rules[m.kind]!.needs);
  if (staff) {
    const [person] = await staffPeople(db, userId);
    if (!person) return none;
    const env = await loadEnv(db), may = (action: Action) => decide(RULES, { person, action, env }).allowed;
    mine = rows.filter((m) => { const r = rules[m.kind]; return !!r && (m.kind !== "request_new" || may("requests.work")) && (!r.needs || may(r.needs)); });
  } else if ((await db.technicianApplication.findUnique({ where: { userId }, select: { status: true } }))?.status !== "approved") return none;
  const waiting = new Set<string>(), who = { id: userId, staff, senior: staff || u.isSenior === true };
  for (const kind of new Set(mine.map((m) => m.kind))) {
    const same = mine.filter((m) => m.kind === kind), waits = rules[kind]!.waits;
    const live = waits ? new Set(await waits(db, same.map((m) => m.target), who)) : null;
    for (const m of same) if (!live || live.has(m.target)) waiting.add(m.id);
  }
  return { staff, mine, waiting };
}
