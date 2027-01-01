import { useState, type FormEvent } from "react";
import { api } from "../api";
import { ErrorNote, useAction } from "./ui";

/** In the order of the Persian week; the numbers are the server's (0 Sunday … 6 Saturday). */
export const WEEK: [day: number, name: string][] = [[6, "شنبه"], [0, "یکشنبه"], [1, "دوشنبه"], [2, "سه‌شنبه"], [3, "چهارشنبه"], [4, "پنجشنبه"], [5, "جمعه"]];
export const dayNames = (days: number[]) => WEEK.filter(([d]) => days.includes(d)).map(([, name]) => name).join("، ");

/** A technician's weekly days off: on their own leave page and on the office's team page. */
export function DaysOff({ url, days, onSaved }: { url: string; days: number[]; onSaved?: (days: number[]) => void }) {
  const [picked, setPicked] = useState(days);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const save = (e: FormEvent) => {
    e.preventDefault(); setSaved(false);
    void act.run(async () => { const r = await api<{ days: number[] }>(url, { method: "PUT", json: { days: picked } }); setPicked(r.days); setSaved(true); onSaved?.(r.days); });
  };
  return (
    <form onSubmit={save}>
      <fieldset className="chips" disabled={act.busy}><legend>روزهای تعطیل هر هفته</legend>
        {WEEK.map(([d, name]) => <label key={d} className="chip"><input type="checkbox" checked={picked.includes(d)} onChange={() => { setSaved(false); setPicked((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d])); }} />{name}</label>)}
      </fieldset>
      <ErrorNote error={act.error} />
      <button className="btn-ghost" disabled={act.busy}>ذخیرهٔ روزهای تعطیل</button>
      {saved && <p className="note ok" role="status">روزهای تعطیل ذخیره شد.</p>}
    </form>
  );
}
