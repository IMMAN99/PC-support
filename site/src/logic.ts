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

/** Jalali months that hold tomorrow to two months ahead (as the live page: Saturday to Wednesday only). */
export function months(now = Date.now()) {
  const noon = Math.floor((now + 3.5 * 3_600_000) / DAY) * DAY + 8.5 * 3_600_000;   // 12:00 in Tehran today
  const first = noon + DAY, last = noon + 60 * DAY, out: { key: string; at: number; days: { d: number; n: number; ok: boolean }[] }[] = [];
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
