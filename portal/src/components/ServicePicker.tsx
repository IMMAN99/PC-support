import { useEffect, useState } from "react";
import { api } from "../api";
import { PRICE_LATER, SERVICE_GROUP, SERVICE_PLACE, UNKNOWN_SERVICE } from "../fa";

export interface Service { id: string; group: string; name: string; about: string | null; credits: number | null; place: string }
export interface ServiceList { creditToman: number; services: Service[] }
/** Service id → how many. */
export type Chosen = Record<string, number>;

const MAX_SERVICES = 10;
/** 20 at most, and never more than the 3,000 credits the server takes for one service. */
const counts = (credits: number | null) => Array.from({ length: Math.min(20, credits ? Math.floor(3000 / credits) : 20) }, (_, i) => i + 1);
const n = (v: number) => v.toLocaleString("fa-IR");
/** As the server (backend/src/jobs/jobs.ts fitsPlace): remote takes only what can be done remotely, a home visit nothing that needs the office. */
export const fitsPlace = (type: string, home: boolean, place: string) => (type === "remote" ? place === "any" : !home || place !== "office");

/** How many of one service: a list, so the digits are Persian and nothing else can be typed. */
export const CountSelect = ({ name, credits, value, onChange }: { name: string; credits: number | null; value: number; onChange: (v: number) => void }) => (
  <label className="field service-count"><span>تعداد</span><select aria-label={`تعداد: ${name}`} value={value} onChange={(e) => onChange(Number(e.target.value))}>
    {counts(credits).map((c) => <option key={c} value={c}>{n(c)}</option>)}</select></label>);

/** Choosing services on a new request (services design §4). `chosen` may keep services that don't suit `type` (they show locked and aren't sent), so changing the type loses nothing.
 *  Without the list there is only the first option: the technician looks first. */
export function ServicePicker({ list, type, chosen, onChange, onOnsite }:
  { list: ServiceList | null; type: string; chosen: Chosen; onChange: (c: Chosen) => void; onOnsite: () => void }) {
  const [available, setAvailable] = useState<number | null>(null);
  const suits = (s: Service) => fitsPlace(type, false, s.place);
  const picked = (list?.services ?? []).filter((s) => chosen[s.id] && suits(s));
  const total = picked.reduce((sum, s) => sum + (s.credits ?? 0) * chosen[s.id], 0);
  const paid = total > 0;
  useEffect(() => { if (paid) api<{ available: number }>("/api/customer/credit-check").then((a) => setAvailable(a.available)).catch(() => {}); }, [paid]);
  const set = (id: string, count: number) => { const { [id]: _, ...rest } = chosen; onChange(count ? { ...rest, [id]: count } : rest); };
  return (
    <fieldset className="services">
      <legend>چه کاری لازم داری؟</legend>
      <label className="check"><input type="checkbox" checked={!picked.length} onChange={() => onChange({})} /><span><strong>{UNKNOWN_SERVICE}</strong></span></label>
      {list && Object.entries(SERVICE_GROUP).map(([g, label]) => {
        const rows = list.services.filter((s) => s.group === g), mine = rows.filter((s) => picked.includes(s)).length;
        return rows.length > 0 && <details key={g} className="step service-choices">
          <summary><span>{label}{mine > 0 && <> <span className="badge ok">{n(mine)} انتخاب</span></>}</span></summary>
          <ul className="plain">{rows.map((s) => {
            const ok = suits(s), on = ok && !!chosen[s.id];
            return <li key={s.id} className="service-row">
              <label className="check"><input type="checkbox" checked={on} disabled={!ok || (!on && picked.length >= MAX_SERVICES)} onChange={(e) => set(s.id, e.target.checked ? 1 : 0)} />
                <span><strong>{s.name}</strong>{s.place !== "any" && <small className="muted"> {SERVICE_PLACE[s.place]}</small>}</span></label>
              <span className="nw">{s.credits === null ? PRICE_LATER : `${n(s.credits)} اعتبار`}</span>
              {s.about && <p className="muted small">{s.about}</p>}
              {on && <CountSelect name={s.name} credits={s.credits} value={chosen[s.id]} onChange={(c) => set(s.id, c)} />}
              {!ok && <p><button type="button" className="btn-ghost" aria-label={`درخواست حضوری می‌دهم: ${s.name}`} onClick={() => { if (list.services.filter((x) => chosen[x.id]).length < MAX_SERVICES) set(s.id, chosen[s.id] ?? 1); onOnsite(); }}>درخواست حضوری می‌دهم</button></p>}
            </li>;
          })}</ul>
          {g === "hardware" && <p className="muted small">قیمت قطعه جداست و پیش از خرید گفته می‌شود.</p>}
        </details>;
      })}
      <div role="status">
        {picked.length >= MAX_SERVICES && <p className="small">بیشتر از ۱۰ خدمت هم‌زمان نمی‌شود.</p>}
        {list && paid && <p><strong>جمع: {n(total)} اعتبار ({n(total * list.creditToman)} تومان).</strong> فعلاً چیزی کم نمی‌شود؛ بعد از بررسی کارشناس و تأیید تو نگه داشته می‌شود.</p>}
        {paid && available !== null && available < total && <p className="small">الان {n(total - available)} اعتبار کم داری. می‌توانی درخواست را بفرستی و پیش از شروع کار اعتبار بخری.</p>}
      </div>
    </fieldset>
  );
}
