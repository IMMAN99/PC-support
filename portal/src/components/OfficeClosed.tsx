import { useCallback, useEffect, useState } from "react";
import { api, faDay, faDigits, isoToJalali, tehranIso } from "../api";
import { ErrorNote, useAction, useConfirm } from "./ui";

const KEY = "office.closed_days";
/** The next 60 days in Tehran, today first; `key` is the server's form, 1405-10-05. */
const nextDays = () => Array.from({ length: 60 }, (_, i) => {
  const iso = tehranIso(Date.now(), i), weekday = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return { key: isoToJalali(iso).replace(/\//g, "-"), label: faDay(iso), work: weekday !== 4 && weekday !== 5 };
});
/** Every half hour the office can close early, 10:30 to 16:30. */
const TIMES = Array.from({ length: 13 }, (_, i) => `${10 + Math.floor((i + 1) / 2)}:${i % 2 ? "00" : "30"}`);

/** The managing director closes the office on a day that is not a public holiday, all day or from a time on; the site shows it within half a minute. */
export function OfficeClosed() {
  const [closed, setClosed] = useState<string[] | null>(null);
  const [pick, setPick] = useState({ day: "", from: "" });
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const read = useCallback(async () => (await api<Record<string, string[]>>("/api/admin/settings"))[KEY] ?? [], []);
  useEffect(() => { let on = true; read().then((d) => { if (on) setClosed(d); }).catch(() => {}); return () => { on = false; }; }, [read]);
  if (!closed) return null;
  const days = nextDays(), today = days[0], of = (entry: string) => entry.slice(0, 10);
  const say = (entry: string) => `${days.find((d) => d.key === of(entry))?.label ?? faDigits(of(entry))}${entry.length > 10 ? `، از ساعت ${faDigits(entry.slice(11))}` : ""}`;
  const free = days.filter((d) => d.work && !closed.includes(d.key)); // a day that closes early can still get another time
  // read again before saving: another tab may have changed the list; days that have passed drop out
  const save = (change: (d: string[]) => string[]) => act.run(async () => {
    const next = [...new Set(change((await read()).filter((d) => of(d) >= today.key)))].sort();
    await api(`/api/admin/settings/${KEY}`, { method: "PUT", json: { value: next } });
    setClosed(next); setPick({ day: "", from: "" });
  });
  const close = async (entry: string) => {
    const booked = await act.run(() => api<{ count: number }>(`/api/admin/office-days/booked?closing=${encodeURIComponent(entry)}`));
    if (!booked) return; // the reason is shown; nothing is closed without knowing who is booked
    if (booked.count && !await confirm({ title: `${booked.count.toLocaleString("fa-IR")} نفر در این زمان نوبت ${booked.count === 1 ? "دارد" : "دارند"}`, confirmLabel: "ببند",
      message: `${say(entry)}. بعد از بستن، نام آن‌ها در صفحهٔ «نوبت‌ها» می‌آید تا پشتیبانی تماس بگیرد. هر کس تا آخر مهلت وقت تازه نگیرد، پیامک لغو می‌گیرد.` })) return;
    await save((x) => [...x.filter((y) => of(y) !== of(entry)), entry]);
  };
  const shown = closed.filter((d) => of(d) >= today.key);
  return <section className="card ov-block">
    <h2>تعطیلی دفتر</h2>
    <p className="muted small">تعطیلی‌های رسمی خودشان روی سایت هستند. اگر دفتر روز دیگری بسته است یا زودتر می‌بندد، اینجا ثبت کن: سایت آن را نشان می‌دهد و مشتری نمی‌تواند آن زمان را انتخاب کند.</p>
    {shown.length > 0 && <ul className="plain">{shown.map((d) => <li key={d} className="row mt-16">
      <span>{say(d)}</span>
      <button className="btn-ghost" disabled={act.busy} aria-label={`حذف تعطیلی ${say(d)}`} onClick={() => void save((x) => x.filter((y) => y !== d))}>حذف</button>
    </li>)}</ul>}
    {today.work && !closed.includes(today.key) && <p><button className="btn-primary" disabled={act.busy} onClick={() => void close(today.key)}>امروز بسته است</button></p>}
    <div className="row">
      <label className="field"><span>روز</span>
        <select value={pick.day} onChange={(e) => setPick({ ...pick, day: e.target.value })}><option value="">انتخاب کن</option>{free.map((d) => <option key={d.key} value={d.key}>{d === today ? `امروز، ${d.label}` : d.label}</option>)}</select></label>
      <label className="field"><span>از ساعت</span>
        <select value={pick.from} onChange={(e) => setPick({ ...pick, from: e.target.value })}><option value="">همهٔ روز</option>{TIMES.map((t) => <option key={t} value={t}>{faDigits(t)}</option>)}</select></label>
      <button className="btn-ghost" disabled={act.busy || !pick.day} onClick={() => void close(pick.from ? `${pick.day}T${pick.from}` : pick.day)}>ثبت تعطیلی</button>
    </div>
    <ErrorNote error={act.error} />
    {dialog}
  </section>;
}
