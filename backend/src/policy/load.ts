import { BadRequestException } from "@nestjs/common";
import { prisma } from "../prisma.js";
import type { Env, Person } from "./engine.js";
import { actionsOf } from "./jobs.js";

const nonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 2_000_000_000; // fits the database's integer
const hours = (v: unknown): v is number => nonNegInt(v) && v <= 8760;
const days = (v: unknown): v is number => nonNegInt(v) && v <= 365;
const bool = (v: unknown): v is boolean => typeof v === "boolean";
const percent = (v: unknown): v is number => nonNegInt(v) && v <= 100;
const minutesOfDay = (v: unknown): v is number => nonNegInt(v) && v >= 1 && v <= 1440;
/** 1,000 to 100,000 Toman, in hundreds. */
const creditPrice = (v: unknown): v is number => nonNegInt(v) && v >= 1000 && v <= 100_000 && v % 100 === 0;
const hour = (v: unknown): v is number => nonNegInt(v) && v <= 23;
const CASHOUT_SOURCES = ["refund", "purchase", "plan"] as const;
const cashoutSources = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((s) => (CASHOUT_SOURCES as readonly unknown[]).includes(s)) && new Set(v).size === v.length;

/** Persian calendar dates like "1405-10-05", each once; the first six months have 31 days, the others at most 30.
 *  "1405-10-05T14:00" is closed from that time on: every half hour from 10:30 to 16:30. */
const PERSIAN_DAY = /^14[0-9]{2}-(0[1-6]-(0[1-9]|[12][0-9]|3[01])|(0[7-9]|1[0-2])-(0[1-9]|[12][0-9]|30))(T(10:30|1[1-6]:[03]0))?$/;
const persianDays = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 100 && v.every((d) => typeof d === "string" && PERSIAN_DAY.test(d)) && new Set(v.map((d: string) => d.slice(0, 10))).size === v.length;

/** Setting keys, their defaults and validators. Only md may change them (rules.ts: settings.edit). */
export const SETTING_KEYS = {
  stage: { default: 0, valid: nonNegInt },
  "separation.strict": { default: false, valid: bool },
  "limits.refund_credits": { default: 45, valid: nonNegInt },
  "limits.goodwill_credits": { default: 45, valid: nonNegInt },
  "credits.toman": { default: 7000, valid: creditPrice },
  // money project 1: which credit sources a customer may cash out (owner: refunds only for now, purchase later)
  "cashout.sources": { default: ["refund"] as string[], valid: cashoutSources },
  "limits.cashout_toman": { default: 2_000_000, valid: nonNegInt },
  "jobs.free_check_minutes": { default: 15, valid: nonNegInt },
  "jobs.confirm_hours": { default: 48, valid: hours },
  "jobs.dispute_hours": { default: 48, valid: hours },
  "jobs.visit_fee_credits": { default: 50, valid: nonNegInt },
  "jobs.welcome_off_percent": { default: 50, valid: percent },
  "jobs.welcome_max_credits": { default: 60, valid: (v: unknown): v is number => nonNegInt(v) && v <= 3000 },
  "jobs.company_share_percent": { default: 15, valid: percent },
  // money project 3: monthly plans (claude/Poshtiban_PC_Plans_Subscriptions_Design.md)
  "plans.priority_per_month": { default: 4, valid: nonNegInt },
  "plans.reminder_days": { default: 3, valid: days },
  "plans.device_changes_per_month": { default: 1, valid: nonNegInt },
  // money project 4: technician pay (claude/Poshtiban_PC_Technician_Pay_Design.md)
  "pay.share_percent": { default: 70, valid: percent },
  "pay.senior_bonus_percent": { default: 3, valid: percent },
  "pay.night_bonus_percent": { default: 5, valid: percent },
  "pay.night_from_hour": { default: 22, valid: hour },
  "pay.night_to_hour": { default: 7, valid: hour },
  "pay.min_withdrawal_toman": { default: 500_000, valid: nonNegInt },
  "pay.debt_limit_toman": { default: 2_000_000, valid: nonNegInt },
  "pay.sheba_wait_days": { default: 7, valid: days },
  "limits.payout_toman": { default: 20_000_000, valid: nonNegInt },
  // money project 5: urgent option (claude/Poshtiban_PC_Urgent_Design.md); fee 0 turns it off
  "urgent.fee_credits": { default: 30, valid: nonNegInt },
  "urgent.deadline_minutes": { default: 15, valid: minutesOfDay },
  // days (or from a time on a day) the owner closes the office, besides the public holidays the site knows (assets/js/site/app.js OFFICE_HOLIDAYS)
  "office.closed_days": { default: [] as string[], valid: persianDays },
} as const;
export type SettingKey = keyof typeof SETTING_KEYS;

/** The rows a person's access is read from; for `select`. In staff_role_grant only `md`, the admin level, still counts. */
export const ACCESS = { staffRoles: { where: { role: "md" }, select: { role: true } }, staffJobs: { select: { job: true } } } as const;
export function accessOf(u: { staffRoles: unknown[]; staffJobs: { job: string }[] }): Pick<Person, "admin" | "jobs" | "actions"> {
  const jobs = u.staffJobs.map((j) => j.job);
  return { admin: u.staffRoles.length > 0, jobs, actions: actionsOf(jobs) };
}

/** Read fresh from the database on every call, never from the session, so a job taken away takes effect at once. */
export async function loadPerson(userId: string): Promise<Person> {
  const u = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { role: true, twoFactorEnabled: true, phoneNumber: true, phoneNumberVerified: true, banned: true, isSenior: true, isOwner: true, ...ACCESS },
  });
  const app = await prisma.technicianApplication.findUnique({ where: { userId }, select: { status: true } });
  return {
    id: userId,
    accountType: u.role === "admin" ? "staff" : u.role === "technician" ? "technician" : "customer",
    ...accessOf(u),
    owner: u.isOwner && u.role === "admin" && u.banned !== true,
    totp: u.twoFactorEnabled === true,
    phone: !!u.phoneNumber && u.phoneNumberVerified === true,
    banned: u.banned === true,
    senior: u.isSenior === true,
    technicianStatus: app?.status ?? null,
    cityId: null, // one city today; city scope arrives with the second office
  };
}

/** Inside a transaction pass its client: a second connection there can wait for one the pool no longer has. */
export async function readSettings(db: Pick<typeof prisma, "setting"> = prisma): Promise<Record<SettingKey, unknown>> {
  const rows = await db.setting.findMany();
  const out = {} as Record<SettingKey, unknown>;
  for (const key of Object.keys(SETTING_KEYS) as SettingKey[]) {
    const spec = SETTING_KEYS[key];
    const row = rows.find((r) => r.key === key);
    if (row && !spec.valid(row.value)) console.error(`Setting ${key} has an invalid stored value; using the default`);
    out[key] = row && spec.valid(row.value) ? row.value : spec.default;
  }
  return out;
}

export async function loadEnv(db: Pick<typeof prisma, "setting" | "user"> = prisma): Promise<Env> {
  const s = await readSettings(db);
  const md = await db.user.findFirst({ select: { id: true }, where: { role: "admin", phoneNumber: { not: null }, phoneNumberVerified: true, OR: [{ banned: false }, { banned: null }], staffRoles: { some: { role: "md" } } } });
  return {
    stage: s.stage as number,
    strict: s["separation.strict"] as boolean,
    refundLimitCredits: s["limits.refund_credits"] as number,
    goodwillLimitCredits: s["limits.goodwill_credits"] as number,
    cashoutLimitToman: s["limits.cashout_toman"] as number,
    payoutLimitToman: s["limits.payout_toman"] as number,
    mdConfirmed: !!md,
  };
}

export async function setSetting(key: SettingKey, value: unknown, actorId: string, db: Pick<typeof prisma, "setting" | "auditLog"> = prisma, reason?: string): Promise<void> {
  const spec = SETTING_KEYS[key];
  if (!spec || !spec.valid(value)) throw new BadRequestException("INVALID_VALUE");
  const from = (await readSettings(db))[key];
  await db.setting.upsert({ where: { key }, create: { key, value, updatedBy: actorId }, update: { value, updatedBy: actorId } });
  await db.auditLog.create({ data: { action: "setting.changed", actorId, target: key, details: { key, from, to: value, ...(reason ? { reason } : {}) } as object } });
}
