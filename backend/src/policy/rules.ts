/**
 * The only place staff permissions are written (design: claude/Poshtiban_PC_Portal_Roles_Permissions_Design.md).
 * Deny by default; a deny rule beats every allow rule. Dispute and city rules arrive with those features.
 */
import type { Ctx, Env, Person, Rule, StaffRole } from "./engine.js";

export const ACTIONS = [
  "requests.view_all", "requests.assign", "requests.cancel", "requests.work",
  "applications.view", "applications.decide", "documents.view",
  "people.search", "technicians.senior_set",
  "staff.manage_admins", "staff.grant_role", "settings.edit", "accounts.recover",
  "leave.view", "leave.decide",
  "change_requests.view", "change_requests.decide",
  "audit.read", "search.stats", "outbox.read",
  "stats.view", "onsite.view", "onsite.assign", "onsite.schedule", "reservations.handle",
  "payments.view", "balances.view", "adjustments.prepare", "adjustments.approve",
  "cashouts.view", "cashouts.prepare", "cashouts.approve", "cashouts.mark_paid",
  "prices.edit", "disputes.view", "disputes.decide", "jobs.view", "debts.view", "debts.record", "subscriptions.view",
  "wallets.view", "payouts.view", "payouts.prepare", "payouts.approve", "payouts.mark_paid",
] as const;
export type Action = (typeof ACTIONS)[number];

const has = (role: StaffRole) => (c: Ctx) => c.person.roles.includes(role);
const allow = (name: string, role: StaffRole, actions: readonly Action[] | "*", reason: string): Rule =>
  ({ name, effect: "allow", actions, reason, when: has(role) });

/** Role pairs one person should not hold (design §5, rule 8): the checker and the checked. */
const FORBIDDEN_PAIRS: readonly [StaffRole, StaffRole][] = [["quality_trust", "head_of_ops"], ["billing", "finance_manager"]];
export const hasForbiddenPair = (roles: Iterable<string>): boolean => {
  const set = new Set(roles);
  return FORBIDDEN_PAIRS.some(([a, b]) => set.has(a) && set.has(b));
};
/** Adjustments count per item and per customer over 30 days (recentCredits), so one big item can't be split into small ones. */
const overLimit = (c: Ctx): boolean => {
  const r = c.record ?? {};
  if (c.action === "cashouts.approve") return Number(r.amountToman ?? 0) > c.env.cashoutLimitToman;
  // paid straight to the technician: the refund is company money until they repay it
  if (c.action === "disputes.decide") return r.approve === true && r.payMethod === "direct" && Number(r.recentCredits ?? 0) + Number(r.credits ?? 0) > c.env.refundLimitCredits;
  if (c.action === "payouts.approve") return Number(r.amountToman ?? 0) > c.env.payoutLimitToman;
  const limit = r.kind === "refund" ? c.env.refundLimitCredits : c.env.goodwillLimitCredits;
  return Number(r.credits ?? 0) > limit || Number(r.recentCredits ?? 0) + Number(r.credits ?? 0) > limit;
};
const pairingForbidden = (c: Ctx): boolean => {
  const r = c.record;
  if (!r || !Array.isArray(r.targetRoles) || typeof r.role !== "string") return false;
  return hasForbiddenPair([...(r.targetRoles as string[]), r.role]);
};

/** Must confirm a mobile number before any staff work. */
export const numberNeeded = ({ person: p, env }: { person: Person; env: Env }) => p.accountType === "staff" && !p.phone && !(p.roles.includes("md") && !env.mdConfirmed);

export const RULES: readonly Rule[] = [
  // md is the «admin» level (claude/Poshtiban_PC_One_Account_Login_Design.md §3): it passes every scope, and the deny rules below still hold.
  allow("admin-all", "md", "*", "an admin may do everything the safety rules allow"),
  allow("head-of-ops", "head_of_ops", ["requests.view_all", "requests.assign", "requests.cancel", "leave.view", "leave.decide", "technicians.senior_set", "applications.view", "reservations.handle"], "runs daily operations"),
  allow("dispatcher", "dispatcher", ["requests.view_all", "requests.assign"], "assigns requests"),
  allow("support", "support", ["requests.view_all", "reservations.handle"], "answers customers about their requests"),
  allow("quality-trust", "quality_trust", ["applications.view", "applications.decide", "documents.view", "audit.read", "people.search"], "vets technicians"),
  allow("recruiter-training", "recruiter_training", ["applications.view", "documents.view", "change_requests.view"], "recruits and trains technicians"),
  allow("product-tech", "product_tech", ["search.stats", "outbox.read", "audit.read"], "runs the platform"),
  allow("growth", "growth", ["stats.view"], "reads request statistics"),
  allow("city-lead", "city_lead", ["onsite.view", "onsite.assign", "onsite.schedule"], "runs the city's in-person visits"),
  allow("technician-work", "technician_work", ["requests.work"], "takes requests from the queue and does the job"),
  // money (claude/Poshtiban_PC_Credits_Payments_Design.md §12): billing prepares and records, finance approves
  allow("billing", "billing", ["payments.view", "balances.view", "adjustments.prepare", "cashouts.view", "cashouts.prepare", "cashouts.mark_paid",
    "disputes.view", "jobs.view", "debts.view", "subscriptions.view", "wallets.view", "payouts.view", "payouts.prepare", "payouts.mark_paid"], "prepares money movements"),
  allow("finance-manager", "finance_manager", ["payments.view", "balances.view", "adjustments.approve", "cashouts.view", "cashouts.approve",
    "prices.edit", "disputes.view", "disputes.decide", "jobs.view", "debts.view", "debts.record", "subscriptions.view", "wallets.view", "payouts.view", "payouts.approve"],
    "approves money movements"),
  allow("support-balances", "support", ["balances.view", "disputes.view", "subscriptions.view", "wallets.view"], "answers customers about their credit"),

  // Owner, 2026-12-23. An MD is left out while no MD has a confirmed number: with the SMS service down, nobody could open the panel to repair it.
  { name: "number-not-confirmed", effect: "deny", actions: "*", reason: "staff work only with a confirmed mobile number", when: numberNeeded },
  { name: "money-prepare-approve", effect: "deny", actions: ["adjustments.approve", "cashouts.approve", "cashouts.mark_paid", "payouts.approve", "payouts.mark_paid"],
    reason: "the person who prepared or approved this can't take its next step",
    when: (c) => (c.action === "cashouts.mark_paid" || c.action === "payouts.mark_paid" ? c.record?.approvedBy : c.record?.preparedBy) === c.person.id },
  { name: "over-limit-needs-md", effect: "deny", actions: ["adjustments.approve", "cashouts.approve", "payouts.approve", "disputes.decide"], reason: "above the limit only the MD approves",
    when: (c) => !c.person.roles.includes("md") && overLimit(c) },
  { name: "payout-not-own", effect: "deny", actions: ["payouts.prepare", "payouts.approve", "payouts.mark_paid", "debts.record"],
    reason: "nobody handles their own withdrawal or debt", when: (c) => !!c.record?.technicianId && c.record.technicianId === c.person.id },
  { name: "dispute-not-own-job", effect: "deny", actions: ["disputes.decide"], reason: "nobody decides a dispute about their own job",
    when: (c) => c.record?.technicianId === c.person.id },
  // One account per person: a worker can also be the customer of the record.
  { name: "not-own-request", effect: "deny", actions: ["requests.work", "requests.cancel"], reason: "a colleague handles this person's own request",
    when: (c) => !!c.record?.customerId && c.record.customerId === c.person.id },
  { name: "not-own-credits", effect: "deny", actions: ["adjustments.prepare", "adjustments.approve", "cashouts.prepare", "cashouts.approve", "cashouts.mark_paid", "disputes.decide"],
    reason: "nobody decides about their own customer credits", when: (c) => !!c.record?.customerId && c.record.customerId === c.person.id },
  { name: "approved-reject-needs-approver", effect: "deny", actions: ["cashouts.prepare", "payouts.prepare"],
    reason: "once approved, only an approver can pull a cash-out back", when: (c) => c.record?.status === "approved" },
  { name: "no-self-grant", effect: "deny", actions: ["staff.grant_role"], reason: "nobody grants a role to themselves",
    when: (c) => c.record?.targetUserId === c.person.id },
  { name: "no-self-recovery", effect: "deny", actions: ["accounts.recover"], reason: "nobody gives a way in to themselves",
    when: (c) => c.record?.targetUserId === c.person.id },
  { name: "owner-by-command-only", effect: "deny", actions: ["staff.grant_role", "staff.manage_admins", "accounts.recover"], reason: "an owner account changes only by the server command",
    when: (c) => c.record?.targetOwner === true },
  { name: "admin-by-owner-only", effect: "deny", actions: ["staff.grant_role", "staff.manage_admins", "accounts.recover"], reason: "only an owner makes, removes or recovers an admin",
    when: (c) => c.record?.touchesAdmin === true && !c.person.owner },
  { name: "strict-pairing", effect: "deny", actions: ["staff.grant_role"], reason: "these two roles must not be held by one person",
    when: (c) => c.env.strict && pairingForbidden(c) },
  { name: "needs-reason-when-loose", effect: "deny", actions: ["staff.grant_role"], reason: "this role pairing needs a written reason",
    when: (c) => !c.env.strict && pairingForbidden(c) && !c.reason?.trim() },
];
