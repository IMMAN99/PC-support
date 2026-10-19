import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.js";

/** Current policy versions. Bump a version when its text changes; acceptances record the version. */
export const POLICIES = {
  terms: { version: "draft-2026-10-19", file: "terms.fa.md", title: "شرایط همکاری کارشناس‌ها" },
  privacy: { version: "draft-2026-10-19", file: "privacy.fa.md", title: "اطلاعیهٔ حریم خصوصی" },
  code_of_conduct: { version: "draft-2026-10-19", file: "code-of-conduct.fa.md", title: "اصول رفتار حرفه‌ای" },
} as const;
export type PolicyKey = keyof typeof POLICIES;
export const POLICY_KEYS = Object.keys(POLICIES) as PolicyKey[];

export function readPolicy(key: PolicyKey) {
  return readFile(join(config.policiesDir, POLICIES[key].file), "utf8");
}
