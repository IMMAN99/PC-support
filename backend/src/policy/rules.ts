/**
 * The only place staff permissions are written (design: claude/Poshtiban_PC_Portal_Roles_Permissions_Design.md).
 * Deny by default; a deny rule beats every allow rule. Money, dispute and city rules arrive with those features.
 */
import type { Ctx, Rule, StaffRole } from "./engine.js";

export const ACTIONS = [
  "requests.view_all", "requests.assign", "requests.cancel",
  "applications.view", "applications.decide", "documents.view",
  "people.search", "technicians.senior_set",
  "staff.manage_admins", "staff.grant_role", "settings.edit",
  "leave.view", "leave.decide",
  "change_requests.view", "change_requests.decide",
  "audit.read", "search.stats", "outbox.read",
  "stats.view", "onsite.view", "onsite.assign", "onsite.schedule",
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
const pairingForbidden = (c: Ctx): boolean => {
  const r = c.record;
  if (!r || !Array.isArray(r.targetRoles) || typeof r.role !== "string") return false;
  return hasForbiddenPair([...(r.targetRoles as string[]), r.role]);
};

export const RULES: readonly Rule[] = [
  // Temporary: md keeps every admin power it had before roles existed. Removed once the role matrix is proven.
  allow("legacy-admin-md", "md", "*", "md keeps today's admin powers"),
  allow("md-staff-admin", "md", ["staff.grant_role", "settings.edit", "staff.manage_admins"], "only the MD changes roles and settings"),
  allow("head-of-ops", "head_of_ops", ["requests.view_all", "requests.assign", "requests.cancel", "leave.view", "leave.decide", "technicians.senior_set"], "runs daily operations"),
  allow("dispatcher", "dispatcher", ["requests.view_all", "requests.assign"], "assigns requests"),
  allow("support", "support", ["requests.view_all"], "answers customers about their requests"),
  allow("quality-trust", "quality_trust", ["applications.view", "applications.decide", "documents.view", "audit.read", "people.search"], "vets technicians"),
  allow("recruiter-training", "recruiter_training", ["applications.view", "documents.view", "change_requests.view"], "recruits and trains technicians"),
  allow("product-tech", "product_tech", ["search.stats", "outbox.read", "audit.read"], "runs the platform"),
  allow("growth", "growth", ["stats.view"], "reads request statistics"),
  allow("city-lead", "city_lead", ["onsite.view", "onsite.assign", "onsite.schedule"], "runs the city's in-person visits"),

  { name: "no-self-grant", effect: "deny", actions: ["staff.grant_role"], reason: "nobody grants a role to themselves",
    when: (c) => c.record?.targetUserId === c.person.id },
  { name: "strict-pairing", effect: "deny", actions: ["staff.grant_role"], reason: "these two roles must not be held by one person",
    when: (c) => c.env.strict && pairingForbidden(c) },
  { name: "needs-reason-when-loose", effect: "deny", actions: ["staff.grant_role"], reason: "this role pairing needs a written reason",
    when: (c) => !c.env.strict && pairingForbidden(c) && !c.reason?.trim() },
];
