import rules from "../../../backend/src/policy/rules.ts?raw";

/** The server's own list of actions and of what each role may do, read from the one place they are written. */
export const ACTIONS = [...rules.slice(rules.indexOf("ACTIONS = ["), rules.indexOf("] as const")).matchAll(/"([\w.]+)"/g)].map((m) => m[1]);
export const ROLES: Record<string, string[]> = {};
for (const [, role, list] of rules.matchAll(/allow\("[\w-]+", "(\w+)", ("\*"|\[[^\]]*\])/g))
  ROLES[role] = [...(ROLES[role] ?? []), ...(list === '"*"' ? ACTIONS : [...list.matchAll(/"([\w.]+)"/g)].map((m) => m[1]))];
/** What GET /api/me/permissions answers for the general manager. */
export const FULL = { roles: ["md"], actions: ACTIONS };
