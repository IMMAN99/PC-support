import { useEffect, useMemo, useState } from "react";
import { api, faDay, faDigits, isoToJalali } from "../api";
import { SLOTS } from "../fa";
import { ErrorNote } from "./ui";

/** A day at the office and which of the two slots (0 = morning, 1 = afternoon), as POST …/day takes them. */
export interface Choice { day: string; slot: 0 | 1 }
interface Open { day: string; slots: number[] }
const WEEK = ["ش", "ی", "د", "س", "چ", "پ", "ج"];
const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);
const add = (iso: string, n: number) => new Date(noon(iso).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const month = (iso: string) => isoToJalali(iso).slice(0, 7);
const Chevron = ({ to }: { to: "next" | "back" }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-arrow={to}>
  <path d={to === "next" ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} /></svg>;

/** The month calendar of the public site for the portal: only the days and slots the server offers. `refresh` (e.g. an error) asks for them again. */
export function DayPicker({ value, onChange, refresh }: { value: Choice | null; onChange: (v: Choice | null) => void; refresh?: unknown }) {
  const [open, setOpen] = useState<Open[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  const [at, setAt] = useState(0);
  useEffect(() => {
    let on = true;
    api<{ days: Open[] }>("/api/office-days").then(({ days }) => {
      if (!on) return;
      setOpen(days); setError(null);
      if (value && !days.find((d) => d.day === value.day)?.slots.includes(value.slot)) onChange(null); // closed meanwhile
    }).catch((e) => { if (on) setError(e); });
    return () => { on = false; };
  }, [round, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const months = useMemo(() => {
    if (!open?.length) return [];
    // every day of each month that has an open one
    const all = new Map<string, string[]>();
    for (let d = add(open[0].day, -31); d <= add(open.at(-1)!.day, 31); d = add(d, 1)) all.set(month(d), [...(all.get(month(d)) ?? []), d]);
    return [...new Set(open.map((d) => month(d.day)))].map((m) => all.get(m)!);
  }, [open]);

  if (error) return <div><ErrorNote error={error} /><button type="button" className="btn-ghost" onClick={() => setRound(round + 1)}>دوباره</button></div>;
  if (!open) return <p className="muted">در حال بارگذاری…</p>;
  if (!months.length) return <p className="note warn">فعلاً روز آزادی نیست؛ با دفتر تماس بگیر.</p>;
  const days = months[Math.min(at, months.length - 1)], slots = (day: string) => open.find((d) => d.day === day)?.slots ?? [];
  const pick = (day: string) => onChange({ day, slot: (value && slots(day).includes(value.slot) ? value.slot : slots(day)[0]) as 0 | 1 });
  return <>
    <fieldset className="day-picker">
      <legend>روز پیشنهادی</legend>
      <div className="day-head">
        <button type="button" className="icon-btn" aria-label="ماه قبل" disabled={at === 0} onClick={() => setAt(at - 1)}><Chevron to="back" /></button>
        <strong aria-live="polite">{noon(days[0]).toLocaleDateString("fa-IR", { month: "long", timeZone: "UTC" })} {faDigits(days[0] && isoToJalali(days[0]).slice(0, 4))}</strong>
        <button type="button" className="icon-btn" aria-label="ماه بعد" disabled={at >= months.length - 1} onClick={() => setAt(at + 1)}><Chevron to="next" /></button>
      </div>
      <div className="day-grid">
        {WEEK.map((w) => <span key={w} className="muted small" aria-hidden="true">{w}</span>)}
        {days.map((d, i) => {
          const free = slots(d).length > 0;
          return <button key={d} type="button" className="day" disabled={!free} aria-pressed={value?.day === d} aria-label={free ? faDay(d) : `${faDay(d)}، بسته`}
            style={i ? undefined : { gridColumnStart: ((noon(d).getUTCDay() + 1) % 7) + 1 }} onClick={() => pick(d)}>{faDigits(String(Number(isoToJalali(d).slice(8))))}</button>;
        })}
      </div>
    </fieldset>
    <fieldset className="chips">
      <legend>ساعت پیشنهادی</legend>
      {SLOTS.map((s, i) => <label key={s} className="chip"><input type="radio" name="slot" checked={(value?.slot ?? 0) === i} disabled={!value || !slots(value.day).includes(i)}
        onChange={() => value && onChange({ day: value.day, slot: i as 0 | 1 })} />{s}</label>)}
    </fieldset>
  </>;
}
