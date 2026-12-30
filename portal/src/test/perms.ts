import rules from "../../../backend/src/policy/rules.ts?raw";
import { actionsOf, DEPARTMENTS } from "../../../backend/src/policy/jobs";

/** The server's own list of actions, and what each job and each department manager may do, read from the one place they are written. */
export const ACTIONS = [...rules.slice(rules.indexOf("ACTIONS = ["), rules.indexOf("] as const")).matchAll(/"([\w.]+)"/g)].map((m) => m[1]);
const grants = Object.entries(DEPARTMENTS).flatMap(([id, jobs]) => [...Object.keys(jobs), `manager:${id}`]);
export const GRANTS: Record<string, string[]> = { admin: ACTIONS, ...Object.fromEntries(grants.map((g) => [g, [...actionsOf([g])]])) };
/** What GET /api/me/permissions answers for the general manager. */
export const FULL = { admin: true, jobs: [], actions: ACTIONS };
