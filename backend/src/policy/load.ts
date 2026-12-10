import { BadRequestException } from "@nestjs/common";
import { prisma } from "../prisma.js";
import { writeAudit } from "../audit/audit.js";
import { STAFF_ROLES, type Env, type Person, type StaffRole } from "./engine.js";

const nonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const bool = (v: unknown): v is boolean => typeof v === "boolean";

/** Setting keys, their defaults and validators. Only md may change them (rules.ts: settings.edit). */
export const SETTING_KEYS = {
  stage: { default: 0, valid: nonNegInt },
  "separation.strict": { default: false, valid: bool },
  "limits.refund_credits": { default: 45, valid: nonNegInt },
  "limits.goodwill_credits": { default: 45, valid: nonNegInt },
} as const;
export type SettingKey = keyof typeof SETTING_KEYS;

const isRole = (r: string): r is StaffRole => (STAFF_ROLES as readonly string[]).includes(r);

/** Read fresh from the database on every call, never from the session, so a removed role takes effect at once. */
export async function loadPerson(userId: string): Promise<Person> {
  const u = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { role: true, twoFactorEnabled: true, banned: true, isSenior: true, staffRoles: { select: { role: true } } },
  });
  const app = await prisma.technicianApplication.findUnique({ where: { userId }, select: { status: true } });
  return {
    id: userId,
    accountType: u.role === "admin" ? "staff" : u.role === "technician" ? "technician" : "customer",
    roles: [...new Set(u.staffRoles.map((g) => g.role).filter(isRole))],
    totp: u.twoFactorEnabled === true,
    banned: u.banned === true,
    senior: u.isSenior === true,
    technicianStatus: app?.status ?? null,
    cityId: null, // one city today; city scope arrives with the second office
  };
}

export async function readSettings(): Promise<Record<SettingKey, unknown>> {
  const rows = await prisma.setting.findMany();
  const out = {} as Record<SettingKey, unknown>;
  for (const key of Object.keys(SETTING_KEYS) as SettingKey[]) {
    const spec = SETTING_KEYS[key];
    const row = rows.find((r) => r.key === key);
    if (row && !spec.valid(row.value)) console.error(`Setting ${key} has an invalid stored value; using the default`);
    out[key] = row && spec.valid(row.value) ? row.value : spec.default;
  }
  return out;
}

export async function loadEnv(): Promise<Env> {
  const s = await readSettings();
  return {
    stage: s.stage as number,
    strict: s["separation.strict"] as boolean,
    refundLimitCredits: s["limits.refund_credits"] as number,
    goodwillLimitCredits: s["limits.goodwill_credits"] as number,
  };
}

export async function setSetting(key: SettingKey, value: unknown, actorId: string): Promise<void> {
  const spec = SETTING_KEYS[key];
  if (!spec || !spec.valid(value)) throw new BadRequestException("INVALID_VALUE");
  const from = (await readSettings())[key];
  await prisma.setting.upsert({ where: { key }, create: { key, value, updatedBy: actorId }, update: { value, updatedBy: actorId } });
  await writeAudit({ action: "setting.changed", actorId, target: key, details: { key, from, to: value } });
}
