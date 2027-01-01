import type { Action } from "./rules.js";

/**
 * What staff can be given, by department (design: claude/Poshtiban_PC_Departments_Jobs_Plan.md): a job is named by its main action, with what else that work needs behind it, so that no job alone leaves a person without its page.
 * A new action belongs here, or in MANAGEMENT when only an admin may do it; a test fails otherwise.
 */
export const DEPARTMENTS = {
  hr: {
    "applications.view": [], "applications.decide": ["applications.view"], "documents.view": ["applications.view"], "leave.view": [], "leave.decide": ["leave.view"],
    "change_requests.view": [], "change_requests.decide": ["change_requests.view"], "technicians.senior_set": ["applications.view"],
  },
  requests: {
    "requests.view_all": [], "requests.assign": ["requests.view_all"], "requests.cancel": ["requests.view_all"],
    "onsite.view": [], "onsite.assign": ["onsite.view", "onsite.schedule"], "reservations.handle": [], "requests.work": [], "team.contact": [],
  },
  finance: {
    "payments.view": [], "balances.view": ["subscriptions.view"], "wallets.view": [], "jobs.view": ["debts.view"],
    "disputes.view": [], "disputes.decide": ["disputes.view"], "prices.edit": ["jobs.view"], "debts.record": ["wallets.view", "debts.view"],
    "adjustments.prepare": ["balances.view"], "adjustments.approve": ["balances.view"],
    "cashouts.view": [], "cashouts.prepare": ["cashouts.view"], "cashouts.approve": ["cashouts.view"], "cashouts.mark_paid": ["cashouts.view"],
    "payouts.view": [], "payouts.prepare": ["payouts.view"], "payouts.approve": ["payouts.view"], "payouts.mark_paid": ["payouts.view"],
    "codes.start": ["codes.view"],
  },
  growth: { "stats.view": [], "codes.prepare": ["codes.view"] },
  technical: { "audit.read": [], "people.search": ["audit.read"], "search.stats": [], "outbox.read": [] },
} as const satisfies Record<string, Partial<Record<Action, readonly Action[]>>>;

/** Never a job: only an admin does these. */
export const MANAGEMENT: readonly Action[] = ["staff.manage_admins", "staff.grant_role", "settings.edit", "accounts.recover"];

const ALL = new Map<string, readonly Action[]>(Object.values(DEPARTMENTS).flatMap((d) => Object.entries(d)));
const MANAGER = "manager:";
const departmentOf = (grant: string) => (grant.startsWith(MANAGER) && Object.hasOwn(DEPARTMENTS, grant.slice(MANAGER.length)) ? DEPARTMENTS[grant.slice(MANAGER.length) as keyof typeof DEPARTMENTS] : null);

export const isManager = (grant: string): boolean => departmentOf(grant) !== null;
/** A job, or `manager:<department>`. */
export const isGrant = (v: unknown): v is string => typeof v === "string" && (ALL.has(v) || isManager(v));

/** Everything these grants open. A name that no longer exists opens nothing. */
export function actionsOf(grants: Iterable<string>): Set<Action> {
  const out = new Set<Action>();
  const open = (job: string) => { out.add(job as Action); ALL.get(job)?.forEach(open); };
  for (const g of grants) {
    const managed = departmentOf(g);
    if (managed) Object.keys(managed).forEach(open);
    else if (ALL.has(g)) open(g);
  }
  return out;
}

/** A managed department's jobs are not kept one by one: the manager has them all. */
export const tidy = (grants: readonly string[]): string[] => {
  const managed = new Set(grants.map(departmentOf).filter((d) => d !== null).flatMap((d) => Object.keys(d)));
  return [...new Set(grants)].filter((g) => !managed.has(g)).sort();
};

/** Two steps of one payment or gift code: the second checks the first. */
const CHECKS: readonly [Action, Action][] = [["adjustments.prepare", "adjustments.approve"], ["cashouts.prepare", "cashouts.approve"], ["cashouts.approve", "cashouts.mark_paid"],
  ["payouts.prepare", "payouts.approve"], ["payouts.approve", "payouts.mark_paid"], ["codes.prepare", "codes.start"]];
/** The checks these grants hold both sides of. */
export const pairsHeld = (grants: Iterable<string>): string[] => { const a = actionsOf(grants); return CHECKS.filter(([x, y]) => a.has(x) && a.has(y)).map((p) => p.join(" + ")); };
