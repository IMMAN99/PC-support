import { BadRequestException } from "@nestjs/common";
import { prisma } from "../prisma.js";
import type { Env, Person } from "./engine.js";
import { actionsOf } from "./jobs.js";

/** A whole number in a range; the settings page shows the range. */
const int = (min = 0, max = 2_000_000_000 /* fits the database's integer */, step = 1) =>
  ({ min, max, valid: (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max && v % step === 0 });
const count = int(), hours = int(0, 8760), days = int(0, 365), percent = int(0, 100), hour = int(0, 23);
const bool = (v: unknown): v is boolean => typeof v === "boolean";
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
  stage: { default: 0, ...count },
  "separation.strict": { default: false, valid: bool },
  "limits.refund_credits": { default: 45, ...count },
  "limits.goodwill_credits": { default: 45, ...count },
  "credits.toman": { default: 7000, ...int(1000, 100_000, 100) /* Toman, in hundreds */ },
  // money project 1: which credit sources a customer may cash out (owner: refunds only for now, purchase later)
  "cashout.sources": { default: ["refund"] as string[], valid: cashoutSources },
  "limits.cashout_toman": { default: 2_000_000, ...count },
  "jobs.free_check_minutes": { default: 15, ...count },
  "jobs.confirm_hours": { default: 48, ...hours },
  "jobs.dispute_hours": { default: 48, ...hours },
  "jobs.visit_fee_credits": { default: 50, ...count },
  "jobs.welcome_off_percent": { default: 50, ...percent },
  "jobs.welcome_max_credits": { default: 60, ...int(0, 3000) },
  "jobs.company_share_percent": { default: 15, ...percent },
  // money project 3: monthly plans (claude/Poshtiban_PC_Plans_Subscriptions_Design.md)
  "plans.priority_per_month": { default: 4, ...count },
  "plans.reminder_days": { default: 3, ...days },
  "plans.device_changes_per_month": { default: 1, ...count },
  // money project 4: technician pay (claude/Poshtiban_PC_Technician_Pay_Design.md)
  "pay.share_percent": { default: 70, ...percent },
  "pay.senior_bonus_percent": { default: 3, ...percent },
  "pay.night_bonus_percent": { default: 5, ...percent },
  "pay.night_from_hour": { default: 22, ...hour },
  "pay.night_to_hour": { default: 7, ...hour },
  "pay.min_withdrawal_toman": { default: 500_000, ...count },
  "pay.debt_limit_toman": { default: 2_000_000, ...count },
  "pay.sheba_wait_days": { default: 7, ...days },
  "limits.payout_toman": { default: 20_000_000, ...count },
  // money project 5: urgent option (claude/Poshtiban_PC_Urgent_Design.md); fee 0 turns it off
  "urgent.fee_credits": { default: 30, ...count },
  "urgent.deadline_minutes": { default: 15, ...int(1, 1440) },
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
