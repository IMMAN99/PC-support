/**
 * When the office is open (claude/Poshtiban_PC_Reservations_Design.md). Days are Tehran days: ISO ("2026-12-26") inside, Persian
 * keys ("1405-10-05") in the owner's setting `office.closed_days`, where "1405-10-05T14:00" means closed from 14:00 that day.
 */
const TEHRAN_MS = 3.5 * 3_600_000; // +03:30 all year
const DAY_MS = 86_400_000;

/** Public holidays, the same list as the site's (assets/js/site/app.js); tools/test_site_office.mjs keeps the two equal. */
export const OFFICE_HOLIDAYS: readonly string[] = [
  "1405-10-02", "1405-10-16", "1405-11-04", "1405-11-22", "1405-12-09", "1405-12-19", "1405-12-20", "1405-12-29",
  "1406-01-01", "1406-01-02", "1406-01-03", "1406-01-04", "1406-01-12", "1406-01-13", "1406-01-14", "1406-02-27",
  "1406-03-04", "1406-03-14", "1406-03-15", "1406-03-24", "1406-03-25", "1406-05-03", "1406-05-11", "1406-05-12",
  "1406-05-20", "1406-05-29", "1406-08-11", "1406-09-21", "1406-10-05", "1406-10-23", "1406-11-22", "1406-11-28",
  "1406-12-08", "1406-12-09", "1406-12-29",
];

/** The two times a customer can choose, in minutes since midnight, with the text stored on the request. */
export const SLOTS = [{ text: "۱۰:۰۰ الی ۱۳:۰۰", ends: 780 }, { text: "۱۴:۰۰ الی ۱۷:۰۰", ends: 1020 }] as const;
export type Slot = 0 | 1;

const PERSIAN = new Intl.DateTimeFormat("en-US-u-ca-persian-nu-latn", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
/** Tehran's wall clock, readable through the UTC getters. */
const wall = (d: Date) => new Date(d.getTime() + TEHRAN_MS);
const minutes = (d: Date) => wall(d).getUTCHours() * 60 + wall(d).getUTCMinutes();

export const tehranIso = (d: Date): string => wall(d).toISOString().slice(0, 10);
/** 0 Sunday … 5 Friday, 6 Saturday. */
export const tehranWeekday = (d: Date): number => wall(d).getUTCDay();
/** The moment it is `hour` (9.5 = 09:30) in Tehran on that day. */
export const tehranAt = (iso: string, hour: number): Date => new Date(Date.parse(`${iso}T00:00:00Z`) + hour * 3_600_000 - TEHRAN_MS);
export const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export function persianKey(iso: string): string {
  const p = Object.fromEntries(PERSIAN.formatToParts(new Date(`${iso}T00:00:00Z`)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
export const tehranKey = (d: Date): string => persianKey(tehranIso(d));

const LABEL = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("fa-IR-u-ca-persian", { ...o, timeZone: "UTC" });
const WEEKDAY = LABEL({ weekday: "long" }), D = LABEL({ day: "numeric" }), MONTH = LABEL({ month: "long" });
/** «شنبه، ۵ دی ۱۴۰۵», the way the site writes a chosen day. */
export function dayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${WEEKDAY.format(d)}، ${D.format(d)} ${MONTH.format(d)} ${fa(persianKey(iso).slice(0, 4))}`;
}

const fa = (s: string) => s.replace(/[0-9]/g, (c) => "۰۱۲۳۴۵۶۷۸۹"[Number(c)]);
/** For SMS templates: no spaces, because a provider may refuse a value that has one. */
export const smsDate = (d: Date): string => fa(tehranKey(d).replaceAll("-", "/"));
export const smsTime = (d: Date): string => fa(wall(d).toISOString().slice(11, 16));

/** From which minute of that day the owner closed the office (0 = the whole day), or null. */
export function closedFrom(iso: string, closed: readonly string[]): number | null {
  const key = persianKey(iso), entry = closed.find((c) => c.startsWith(key));
  if (!entry) return null;
  const t = entry.slice(11);
  return t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : 0;
}
export function isClosedAt(at: Date, closed: readonly string[]): boolean {
  const from = closedFrom(tehranIso(at), closed);
  return from !== null && minutes(at) >= from;
}

/** What a customer may choose on that day: Saturday to Wednesday, no holiday, and only a slot that ends before the office closes. */
export function openSlots(iso: string, closed: readonly string[]): Slot[] {
  const weekday = new Date(`${iso}T00:00:00Z`).getUTCDay();
  if (weekday === 4 || weekday === 5 || OFFICE_HOLIDAYS.includes(persianKey(iso))) return [];
  const from = closedFrom(iso, closed) ?? 1440;
  return ([0, 1] as const).filter((s) => SLOTS[s].ends <= from);
}

/** The days a customer can choose from now to 60 days ahead, without slots that are already over. */
export function openDays(closed: readonly string[], now: Date): { day: string; slots: Slot[] }[] {
  const today = tehranIso(now);
  return Array.from({ length: 61 }, (_, i) => addDays(today, i))
    .map((day) => ({ day, slots: openSlots(day, closed).filter((s) => day !== today || SLOTS[s].ends > minutes(now)) }))
    .filter((d) => d.slots.length);
}

/** A confirmed office time, whatever the request began as: a remote job can end with an office appointment. */
export const OFFICE = { status: "appointment_scheduled", appointmentKind: "office", isSample: false } as const;
