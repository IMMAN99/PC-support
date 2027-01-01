import { BadRequestException, ConflictException } from "@nestjs/common";
import { prisma } from "../prisma.js";
import { holders, notify } from "../staff-messages/notify.js";
import { readSettings, setSetting, SETTING_KEYS, type SettingKey } from "./load.js";

/** Those with a page of their own, and `stage`, which no page shows; «تنظیمات» has all the others. */
const ELSEWHERE: readonly string[] = ["stage", "credits.toman", "office.closed_days"];
export const onSettingsPage = (key: string) => !ELSEWHERE.includes(key);

/** Every setting of the page: now, normally, its range (numbers only), and who changed it last. */
export async function settingsPage() {
  const now = await readSettings(), rows = await prisma.setting.findMany();
  const people = new Map((await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.updatedBy) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return Object.fromEntries((Object.keys(SETTING_KEYS) as SettingKey[]).filter(onSettingsPage).map((key) => {
    const { valid: _v, default: normal, ...range } = SETTING_KEYS[key], row = rows.find((r) => r.key === key);
    return [key, { value: now[key], normal, ...range, by: people.get(row?.updatedBy ?? "") ?? null, at: row?.updatedAt ?? null }];
  }));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const SHARES: readonly SettingKey[] = ["pay.share_percent", "pay.senior_bonus_percent", "pay.night_bonus_percent"];

/** `was` is what the screen showed, so somebody else's change in the meantime is never written over. The other admins get a message. */
export async function changeSetting(key: SettingKey, value: unknown, was: unknown, actorId: string, reason: string): Promise<void> {
  if (!SETTING_KEYS[key].valid(value)) throw new BadRequestException("INVALID_VALUE");
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('settings'))`;
    const now = await readSettings(tx);
    if (!same(now[key], was)) throw new ConflictException("SETTING_CHANGED");
    if (same(now[key], value)) return;
    // a senior technician at night would get more than the customer paid
    if (SHARES.includes(key) && (value as number) > (now[key] as number) && SHARES.reduce((sum, k) => sum + ((k === key ? value : now[k]) as number), 0) > 100) throw new BadRequestException("PAY_OVER_100");
    await setSetting(key, value, actorId, tx, reason);
    await notify(tx, "setting_changed", key, await holders(tx, "settings.edit"), { by: actorId, sms: false });
  });
}
