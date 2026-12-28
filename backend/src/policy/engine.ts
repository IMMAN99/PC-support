/** Pure policy evaluator: named allow/deny rules over person, action, record and settings. Deny wins; no match is a refusal. */

export const STAFF_ROLES = [
  "md", "head_of_ops", "dispatcher", "support", "quality_trust", "recruiter_training",
  "finance_manager", "billing", "product_tech", "growth", "city_lead", "technician_work",
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export type Person = {
  id: string;
  accountType: "customer" | "technician" | "staff";
  roles: StaffRole[];
  /** Set only by the server command (cli/owner.ts). */
  owner: boolean;
  totp: boolean;
  /** Has a mobile number confirmed by a code. */
  phone: boolean;
  banned: boolean;
  senior: boolean;
  technicianStatus: string | null;
  cityId: string | null;
};

export type Env = { stage: number; strict: boolean; refundLimitCredits: number; goodwillLimitCredits: number; cashoutLimitToman: number; payoutLimitToman: number;
  /** Some working managing director has a confirmed number. */
  mdConfirmed: boolean };

export type Ctx<A extends string = string> = { person: Person; action: A; record?: Record<string, unknown>; env: Env; reason?: string };

export type Rule = { name: string; effect: "allow" | "deny"; actions: readonly string[] | "*"; reason: string; when: (c: Ctx) => boolean };

export type Decision = { allowed: boolean; rule: string | null; reason: string };

const applying = (rules: readonly Rule[], c: Ctx) => rules.filter((r) => (r.actions === "*" || r.actions.includes(c.action)) && r.when(c));

/** Names of every deny rule that applies, not only the first. */
export const denials = (rules: readonly Rule[], c: Ctx): string[] => applying(rules, c).filter((r) => r.effect === "deny").map((r) => r.name);

export function decide(rules: readonly Rule[], c: Ctx): Decision {
  const matching = applying(rules, c);
  const hit = matching.find((r) => r.effect === "deny") ?? matching.find((r) => r.effect === "allow");
  if (!hit) return { allowed: false, rule: null, reason: "no-rule" };
  return { allowed: hit.effect === "allow", rule: hit.name, reason: hit.reason };
}
