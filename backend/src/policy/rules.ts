/**
 * The only place the safety rules are written (design: claude/Poshtiban_PC_One_Account_Login_Design.md §3); which job opens what is in jobs.ts.
 * Deny by default; a deny rule beats every allow rule.
 */
import type { Ctx, Env, Person, Rule } from "./engine.js";

export const ACTIONS = [
  "requests.view_all", "requests.assign", "requests.cancel", "requests.work",
  "applications.view", "applications.decide", "documents.view",
  "people.search", "technicians.senior_set",
  "staff.manage_admins", "staff.grant_role", "settings.edit", "accounts.recover",
  "leave.view", "leave.decide",
  "change_requests.view", "change_requests.decide",
  "audit.read", "search.stats", "outbox.read",
  "stats.view", "onsite.view", "onsite.assign", "onsite.schedule", "reservations.handle", "team.contact",
  "payments.view", "balances.view", "adjustments.prepare", "adjustments.approve",
  "cashouts.view", "cashouts.prepare", "cashouts.approve", "cashouts.mark_paid",
  "prices.edit", "disputes.view", "disputes.decide", "jobs.view", "debts.view", "debts.record", "subscriptions.view",
  "wallets.view", "payouts.view", "payouts.prepare", "payouts.approve", "payouts.mark_paid",
  "codes.view", "codes.prepare", "codes.start",
] as const;
export type Action = (typeof ACTIONS)[number];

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
/** Must confirm a mobile number before any staff work. */
export const numberNeeded = ({ person: p, env }: { person: Person; env: Env }) => p.accountType === "staff" && !p.phone && !(p.admin && !env.mdConfirmed);

export const RULES: readonly Rule[] = [
  { name: "admin-all", effect: "allow", actions: "*", reason: "an admin may do everything the safety rules allow", when: (c) => c.person.admin },
  { name: "has-job", effect: "allow", actions: "*", reason: "one of this person's jobs", when: (c) => c.person.actions.has(c.action) },

  // Owner, 2026-12-23. An MD is left out while no MD has a confirmed number: with the SMS service down, nobody could open the panel to repair it.
  { name: "number-not-confirmed", effect: "deny", actions: "*", reason: "staff work only with a confirmed mobile number", when: numberNeeded },
  { name: "money-prepare-approve", effect: "deny", actions: ["adjustments.approve", "cashouts.approve", "cashouts.mark_paid", "payouts.approve", "payouts.mark_paid", "codes.start"],
    reason: "the person who prepared or approved this can't take its next step",
    when: (c) => (c.action === "cashouts.mark_paid" || c.action === "payouts.mark_paid" ? c.record?.approvedBy : c.record?.preparedBy) === c.person.id },
  { name: "over-limit-needs-md", effect: "deny", actions: ["adjustments.approve", "cashouts.approve", "payouts.approve", "disputes.decide"], reason: "above the limit only the MD approves",
    when: (c) => !c.person.admin && overLimit(c) },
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
  { name: "no-self-grant", effect: "deny", actions: ["staff.grant_role"], reason: "nobody gives access to themselves",
    when: (c) => c.record?.targetUserId === c.person.id },
  { name: "no-self-recovery", effect: "deny", actions: ["accounts.recover"], reason: "nobody gives a way in to themselves",
    when: (c) => c.record?.targetUserId === c.person.id },
  { name: "owner-by-command-only", effect: "deny", actions: ["staff.grant_role", "staff.manage_admins", "accounts.recover"], reason: "an owner account changes only by the server command",
    when: (c) => c.record?.targetOwner === true },
  { name: "admin-by-owner-only", effect: "deny", actions: ["staff.grant_role", "staff.manage_admins", "accounts.recover"], reason: "only an owner makes, removes or recovers an admin",
    when: (c) => c.record?.touchesAdmin === true && !c.person.owner },
  { name: "strict-pairing", effect: "deny", actions: ["staff.grant_role"], reason: "two jobs that check each other must not be held by one person, except a department manager",
    when: (c) => c.env.strict && c.record?.checksThemselves === true },
  { name: "needs-reason-when-loose", effect: "deny", actions: ["staff.grant_role"], reason: "two jobs that check each other need a written reason",
    when: (c) => !c.env.strict && c.record?.checksThemselves === true && !c.reason?.trim() },
];
