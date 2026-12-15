/** Bucketing for the growth statistics page. Tehran is a fixed UTC+03:30 (no daylight saving since 2022). */
export const PERIODS = ["1d", "1w", "30d", "90d", "6m", "12m"] as const;
export type Period = (typeof PERIODS)[number];
export type Unit = "hour" | "day" | "week" | "month";

const OFF = 210 * 60_000;
const DAY = 86_400_000;
const wall = (d: Date) => new Date(d.getTime() + OFF); // read with getUTC* = Tehran wall clock
const midnight = (w: Date) => Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate());
const sinceSaturday = (w: Date) => (w.getUTCDay() + 1) % 7; // Saturday 0 … Friday 6
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

export function bucketOf(d: Date, unit: Unit): string {
  const w = wall(d);
  if (unit === "hour") return `${ymd(midnight(w))}T${String(w.getUTCHours()).padStart(2, "0")}:00`;
  if (unit === "day") return ymd(midnight(w));
  if (unit === "week") return ymd(midnight(w) - sinceSaturday(w) * DAY);
  return `${ymd(midnight(w)).slice(0, 7)}-01`;
}

export function periodRange(period: Period, now: Date): { from: Date; unit: Unit } {
  const w = wall(now);
  const back = (ms: number) => new Date(now.getTime() - ms);
  const monthsBack = (n: number) => { // same Tehran day n months back, clamped to that month's last day (31 Dec − 6 m = 30 Jun)
    const y = w.getUTCFullYear(), m = w.getUTCMonth() - n, last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, Math.min(w.getUTCDate(), last), w.getUTCHours(), w.getUTCMinutes(), w.getUTCSeconds()) - OFF);
  };
  switch (period) {
    case "1d": return { from: new Date(midnight(w) - OFF), unit: "hour" };
    case "1w": return { from: new Date(midnight(w) - sinceSaturday(w) * DAY - OFF), unit: "day" };
    case "30d": return { from: back(30 * DAY), unit: "day" };
    case "90d": return { from: back(90 * DAY), unit: "week" };
    case "6m": return { from: monthsBack(6), unit: "month" };
    case "12m": return { from: monthsBack(12), unit: "month" };
  }
}

/** Every bucket from `from` to `to`, oldest first, empty ones included. */
export function buckets(from: Date, to: Date, unit: Unit): string[] {
  const step = unit === "hour" ? 3_600_000 : DAY;
  const out = new Set<string>();
  for (let t = from.getTime(); t <= to.getTime(); t += step) out.add(bucketOf(new Date(t), unit));
  out.add(bucketOf(to, unit));
  return [...out];
}
