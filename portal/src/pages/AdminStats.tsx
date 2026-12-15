import { useEffect, useState, type KeyboardEvent } from "react";
import { api } from "../api";
import { ErrorNote } from "../components/ui";

const PERIODS: [value: string, label: string][] = [["1d", "امروز"], ["1w", "هفته"], ["30d", "۳۰ روز"], ["90d", "۹۰ روز"], ["6m", "۶ ماه"], ["12m", "۱۲ ماه"]];
interface Stats {
  total: number; outcome: { resolved: number; cancelled: number; open: number }; byType: { remote: number; onsite: number };
  unit: "hour" | "day" | "week" | "month"; series: { start: string; count: number }[]; topCategories: { topic: string; count: number }[];
}
const n = (v: number) => v.toLocaleString("fa-IR");
const pct = (part: number, all: number) => (all ? Math.round((part * 100) / all) : 0).toLocaleString("fa-IR");
/** A bucket's label: hours show the hour, months the month, days and weeks the date (weeks start Saturday). */
function label(start: string, unit: Stats["unit"]): string {
  if (unit === "hour") return `ساعت ${n(Number(start.slice(11, 13)))}`;
  const d = new Date(`${start.slice(0, 10)}T12:00:00+03:30`);
  if (unit === "month") return d.toLocaleDateString("fa-IR", { month: "long", year: "numeric", timeZone: "Asia/Tehran" });
  const day = d.toLocaleDateString("fa-IR", { month: "short", day: "numeric", timeZone: "Asia/Tehran" });
  return unit === "week" ? `هفتهٔ ${day}` : day;
}

/** Growth's statistics: counts only, never a customer (design: claude/Poshtiban_PC_Growth_CityLead_Pages_Design.md). */
export function AdminStats() {
  const [period, setPeriod] = useState("30d");
  const [s, setS] = useState<Stats | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    setError(null);
    api<Stats>(`/api/admin/stats?period=${period}`).then((r) => { if (live) setS(r); }).catch((e) => { if (live) setError(e); });
    return () => { live = false; };
  }, [period]);
  /** Tabs keyboard pattern: arrows move along the row (in RTL the left arrow goes to the next tab), Home/End jump to the ends. */
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const rtl = e.currentTarget.closest("[dir]")?.getAttribute("dir") !== "ltr";
    const i = PERIODS.findIndex(([v]) => v === period);
    const step = { ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1 }[e.key];
    const to = e.key === "Home" ? 0 : e.key === "End" ? PERIODS.length - 1 : step !== undefined ? (i + step + PERIODS.length) % PERIODS.length : -1;
    if (to < 0) return;
    e.preventDefault();
    setPeriod(PERIODS[to][0]);
    e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role=tab]")[to]?.focus();
  };
  const max = Math.max(1, ...(s?.series ?? []).map((b) => b.count));
  return (
    <main className="wide">
      <h1>آمار درخواست‌ها</h1>
      <div className="seg" role="tablist" aria-label="بازهٔ زمانی">
        {PERIODS.map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={period === v} tabIndex={period === v ? 0 : -1}
          onClick={() => setPeriod(v)} onKeyDown={onTabKey}>{l}</button>)}
      </div>
      <ErrorNote error={error} />
      {s && (s.total === 0 ? <p className="muted">در این بازه درخواستی ثبت نشده.</p> : <>
        <div className="tiles">
          {([["کل", s.total], ["حل‌شده", s.outcome.resolved], ["لغوشده", s.outcome.cancelled], ["باز", s.outcome.open]] as const).map(([t, v]) =>
            <div key={t} className="card tile"><strong className="tile-n">{n(v)}</strong><span>{t}</span></div>)}
        </div>
        <div className="ov-grid">
          <section className="card ov-block">
            <h2>درخواست‌ها در طول زمان</h2>
            <div className="stat-bars">{s.series.map((b) =>
              <div key={b.start} className="stat-bar" role="img" aria-label={`${label(b.start, s.unit)}: ${n(b.count)} درخواست`} title={`${label(b.start, s.unit)}: ${n(b.count)}`}>
                <span style={{ height: `${(b.count * 100) / max}%` }} />
              </div>)}
            </div>
          </section>
          <section className="card ov-block">
            <h2>پرتکرارترین مشکل‌ها</h2>
            <ul className="plain ov-feed">{s.topCategories.map((c) => <li key={c.topic}><span>{c.topic}</span><span className="muted nw">{n(c.count)}</span></li>)}</ul>
            <h2>ریموت و حضوری</h2>
            <p>ریموت {pct(s.byType.remote, s.total)}٪ ({n(s.byType.remote)}) · حضوری {pct(s.byType.onsite, s.total)}٪ ({n(s.byType.onsite)})</p>
          </section>
        </div>
      </>)}
    </main>
  );
}
