/* The page's own rules, without React: tested by `npm test` (site/test/logic.test.mjs). */
export const WEEK = ["sat", "sun", "mon", "tue", "wed", "thu", "fri"];

/* Same formula as the live page (assets/js/site/app.js bottleneckScore): an illustration, not a measurement. */
export type Parts = { cpu: string; ram: string; storage: string };
export function score({ cpu, ram, storage }: Parts): [number, "storage" | "ram" | "cpu" | "balanced"] {
  let s = 90;
  s -= storage === "hdd" ? 45 : storage === "sata" ? 15 : 0;
  s -= ram === "low" ? 30 : ram === "mid" ? 10 : 0;
  s -= cpu === "low" ? 20 : cpu === "mid" ? 5 : 0;
  return [Math.max(25, Math.min(98, s)), storage === "hdd" ? "storage" : ram === "low" ? "ram" : cpu === "low" ? "cpu" : "balanced"];
}

/* Same prices as the live page (assets/js/site/app.js PRICING). */
export const TOMAN = 7000, thousand = (v: number) => Math.round(v / 1000) * 1000;
export const buy = (c: number) => { const off = c >= 900 ? 10 : c >= 300 ? 5 : 0; return { off, toman: thousand(c * TOMAN * (100 - off) / 100) }; };

const DAY = 86_400_000;
export const fmt = (o: Intl.DateTimeFormatOptions, lang: "fa" | "en" | "num") => new Intl.DateTimeFormat(lang === "fa" ? "fa-IR-u-ca-persian" : lang === "en" ? "en-US" : "en-US-u-ca-persian-nu-latn", { timeZone: "Asia/Tehran", ...o });
const part = (d: number, p: "year" | "month" | "day") => Number(fmt({ year: "numeric", month: "numeric", day: "numeric" }, "num").formatToParts(d).find((x) => x.type === p)!.value);
export const column = (d: number) => WEEK.indexOf(fmt({ weekday: "short" }, "en").format(d).toLowerCase());

/** 12:00 in Tehran on that day, and the minutes since its midnight. */
export const noonOf = (now: number) => Math.floor((now + 3.5 * 3_600_000) / DAY) * DAY + 8.5 * 3_600_000, minutes = (now: number) => Math.floor((now + 3.5 * 3_600_000) % DAY / 60_000);
/** After 13:00 today's morning hours are gone. */
export const morningGone = (d: number, now = Date.now()) => d === noonOf(now) && minutes(now) >= 780;

// The words the staff pages read, whatever language the page shows (as the live page).
const DAYS = ["شنبه", "یک‌شنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنج‌شنبه", "جمعه"], MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const plain = (v: number) => v.toLocaleString("fa-IR", { useGrouping: false });
export const dateText = (d: number) => `${DAYS[column(d)]}، ${plain(part(d, "day"))} ${MONTHS[part(d, "month") - 1]} ${plain(part(d, "year"))}`;
export const SLOTS = { morning: "۱۰:۰۰ الی ۱۳:۰۰", afternoon: "۱۴:۰۰ الی ۱۷:۰۰" };

/** Open now, by the weekly hours (Saturday to Wednesday, 10:00 to 17:00 in Tehran). Text keys; `day`: the day it opens. */
export function office(now = Date.now()): { open: boolean; title: string; sub: string; day?: string } {
  const m = minutes(now), work = column(noonOf(now)) < 5;
  if (work && m >= 600 && m < 1020) return { open: true, title: "office.status.open", sub: "office.status.until" };
  const shut = { open: false, title: "office.status.closed" };
  if (work && m < 600) return { ...shut, sub: "office.status.today" };
  let d = noonOf(now) + DAY;
  while (column(d) > 4) d += DAY;
  return { ...shut, sub: "office.status.day", day: `office.day.${WEEK[column(d)]}` };
}

/** Jalali months that hold today (tomorrow after 17:00) to two months ahead (as the live page: Saturday to Wednesday only). */
export function months(now = Date.now()) {
  const noon = noonOf(now), first = minutes(now) >= 1020 ? noon + DAY : noon, last = noon + 60 * DAY, out: { key: string; at: number; days: { d: number; n: number; ok: boolean }[] }[] = [];
  for (let d = noon - (part(noon, "day") - 1) * DAY; d <= last || part(d, "day") !== 1; d += DAY) {
    const key = `${part(d, "year")}-${part(d, "month")}`;
    if (out.at(-1)?.key !== key) out.push({ key, at: d, days: [] });
    out.at(-1)!.days.push({ d, n: part(d, "day"), ok: d >= first && d <= last && column(d) < 5 });
  }
  return out.filter((m) => m.days.some((x) => x.ok));
}

/** Persian and Arabic digits as Latin ones. */
export const latin = (s: string) => s.replace(/[۰-۹٠-٩]/g, (d) => String(d.charCodeAt(0) & 15));
/** An Iranian mobile number, typed with Persian, Arabic or Latin digits. */
export const isMobile = (s: string) => /^09\d{9}$/.test(latin(s.trim()));
