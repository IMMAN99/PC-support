import { useCallback, useEffect, useState } from "react";
import { api, isoToJalali } from "../api";
import { ErrorNote, useAction } from "./ui";

const KEY = "office.closed_days";
const DAY = 86_400_000;
/** The next 60 days in Tehran (+03:30 all year), today first; `key` is the server's form, 1405-10-05. */
const nextDays = () => Array.from({ length: 60 }, (_, i) => {
  const iso = new Date(Date.now() + 3.5 * 3_600_000 + i * DAY).toISOString().slice(0, 10), noon = new Date(`${iso}T12:00:00Z`);
  const part = (o: Intl.DateTimeFormatOptions) => noon.toLocaleDateString("fa-IR", { ...o, timeZone: "UTC" });
  return { key: isoToJalali(iso).replace(/\//g, "-"), label: `${part({ weekday: "long" })} ${part({ day: "numeric" })} ${part({ month: "long" })}`, work: noon.getUTCDay() !== 4 && noon.getUTCDay() !== 5 };
});

/** The managing director closes the office on a day that is not a public holiday; the site shows it within half a minute. */
export function OfficeClosed() {
  const [closed, setClosed] = useState<string[] | null>(null);
  const [pick, setPick] = useState("");
  const act = useAction();
  const read = useCallback(async () => (await api<Record<string, string[]>>("/api/admin/settings"))[KEY] ?? [], []);
  useEffect(() => { let on = true; read().then((d) => { if (on) setClosed(d); }).catch(() => {}); return () => { on = false; }; }, [read]);
  if (!closed) return null;
  const days = nextDays(), name = new Map(days.map((d) => [d.key, d.label])), today = days[0];
  const free = days.filter((d) => d.work && !closed.includes(d.key));
  // read again before saving: another tab may have changed the list; days that have passed drop out
  const save = (change: (d: string[]) => string[]) => act.run(async () => {
    const next = [...new Set(change((await read()).filter((d) => d >= today.key)))].sort();
    await api(`/api/admin/settings/${KEY}`, { method: "PUT", json: { value: next } });
    setClosed(next); setPick("");
  });
  const shown = closed.filter((d) => d >= today.key);
  return <section className="card ov-block">
    <h2>تعطیلی دفتر</h2>
    <p className="muted small">تعطیلی‌های رسمی خودشان روی سایت هستند. اگر دفتر روز دیگری بسته است، اینجا ثبت کن: سایت می‌نویسد «دفتر الان بسته است» و مشتری نمی‌تواند آن روز را برای مراجعه انتخاب کند.</p>
    {shown.length > 0 && <ul className="plain">{shown.map((d) => <li key={d} className="row mt-16">
      <span>{name.get(d) ?? d}</span>
      <button className="btn-ghost" disabled={act.busy} aria-label={`حذف تعطیلی ${name.get(d) ?? d}`} onClick={() => void save((x) => x.filter((y) => y !== d))}>حذف</button>
    </li>)}</ul>}
    {today.work && !closed.includes(today.key) && <p><button className="btn-primary" disabled={act.busy} onClick={() => void save((x) => [...x, today.key])}>امروز بسته است</button></p>}
    <div className="row">
      <label className="field"><span>روز دیگر</span>
        <select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">انتخاب کن</option>{free.filter((d) => d !== today).map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</select></label>
      <button className="btn-ghost" disabled={act.busy || !pick} onClick={() => void save((x) => [...x, pick])}>ثبت تعطیلی</button>
    </div>
    <ErrorNote error={act.error} />
  </section>;
}
