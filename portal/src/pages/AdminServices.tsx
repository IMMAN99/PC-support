import { useCallback, useEffect, useState } from "react";
import { api, latinDigits } from "../api";
import { PRICE_LATER, SERVICE_GROUP, SERVICE_PLACE } from "../fa";
import { ErrorNote, useAction } from "../components/ui";
import { usePermissions } from "../session";

interface Service { id: string; name: string; nameEn: string | null; about: string | null; aboutEn: string | null; group: string; place: string; credits: number | null; sort: number; active: boolean }
type Form = { id: string | null } & Record<"name" | "nameEn" | "about" | "aboutEn" | "group" | "place" | "credits" | "sort", string>;
const EMPTY: Form = { id: null, name: "", nameEn: "", about: "", aboutEn: "", group: "software", place: "any", credits: "", sort: "100" };
const n = (v: number) => v.toLocaleString("fa-IR");
/** A whole number as people type it or as the pages show it: 500000, 500,000 or ۵۰۰٬۰۰۰. */
export const num = (v: string) => { const t = latinDigits(v.trim()); return /^(\d+|\d{1,3}([,٬،]\d{3})+)$/.test(t) ? Number(t.replace(/\D/g, "")) : NaN; };

/** The price of one credit. Every price in Toman follows it, so it takes a reason and a second press after two examples. */
function CreditPrice({ now, onSaved }: { now: number; onSaved: () => void }) {
  const act = useAction();
  const [value, setValue] = useState(""), [reason, setReason] = useState(""), [ask, setAsk] = useState(false);
  const next = num(value), ok = next >= 1000 && next <= 100_000 && next % 100 === 0 && next !== now && reason.trim().length >= 3;
  const save = () => void act.run(async () => {
    await api("/api/admin/settings/credits.toman", { method: "PUT", json: { value: next, reason: reason.trim() } });
    setValue(""); setReason(""); setAsk(false); onSaved();
  });
  return <section className="card">
    <h2>قیمت هر اعتبار</h2>
    <p><strong>{n(now)} تومان</strong></p>
    <label className="field"><span>قیمت تازه (تومان، مضرب ۱۰۰)</span><input inputMode="numeric" value={value} onChange={(e) => { setValue(e.target.value); setAsk(false); }} /></label>
    <label className="field"><span>دلیل</span><input maxLength={500} value={reason} onChange={(e) => { setReason(e.target.value); setAsk(false); }} /></label>
    {ask && ok ? <div className="note warn" role="alert">
      <p>قیمت هر اعتبار از {n(now)} به {n(next)} تومان عوض می‌شود. یک خدمت ۳۰ اعتباری از {n(30 * now)} به {n(30 * next)} تومان می‌رسد. اعتبارهای خریده‌شده عوض نمی‌شوند.</p>
      <div className="row-actions">
        <button type="button" className="btn btn-primary" disabled={act.busy} onClick={save}>تأیید و تغییر قیمت</button>
        <button type="button" className="btn-ghost" onClick={() => setAsk(false)}>انصراف</button>
      </div>
    </div> : <button type="button" className="btn-ghost" disabled={!ok} onClick={() => setAsk(true)}>تغییر قیمت</button>}
    <ErrorNote error={act.error} />
  </section>;
}

/** «خدمات و قیمت اعتبار»: the one list that technicians price from and the website shows (claude/Poshtiban_PC_Services_In_Person_Design.md part 3). */
export function AdminServices() {
  const { can } = usePermissions();
  const [rows, setRows] = useState<Service[] | null>(null);
  const [toman, setToman] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [edit, setEdit] = useState<Form | null>(null);
  const act = useAction();
  const load = useCallback(() => {
    api<Service[]>("/api/admin/prices").then(setRows).catch(setError);
    api<{ creditToman: number }>("/api/services").then((r) => setToman(r.creditToman)).catch(setError);
  }, []);
  useEffect(load, [load]);

  const credits = edit?.credits.trim() ? num(edit.credits) : null;
  const ok = !!edit && edit.name.trim().length >= 2 && (credits === null || (credits >= 1 && credits <= 3000)) && num(edit.sort) >= 0 && num(edit.sort) <= 10_000;
  const save = () => void act.run(async () => {
    if (!edit) return;
    const { id, name, nameEn, about, aboutEn, group, place, sort } = edit;
    await api(id ? `/api/admin/prices/${id}` : "/api/admin/prices", { method: id ? "PATCH" : "POST",
      json: { name: name.trim(), nameEn: nameEn.trim(), about: about.trim(), aboutEn: aboutEn.trim(), group, place, credits, sort: num(sort) } });
    setEdit(null); load();
  });
  const toggle = (s: Service) => void act.run(async () => { await api(`/api/admin/prices/${s.id}`, { method: "PATCH", json: { active: !s.active } }); load(); });
  const text = (key: "name" | "nameEn" | "about" | "aboutEn", label: string, max: number, dir?: "ltr") =>
    <label className="field"><span>{label}</span><input dir={dir} maxLength={max} value={edit![key]} onChange={(e) => setEdit({ ...edit!, [key]: e.target.value })} /></label>;
  const choice = (key: "group" | "place", label: string, options: Record<string, string>) =>
    <label className="field"><span>{label}</span><select value={edit![key]} onChange={(e) => setEdit({ ...edit!, [key]: e.target.value })}>
      {Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>;
  const form = edit && <div className="onsite-panel">
    {text("name", "نام خدمت", 80)}
    {choice("group", "گروه", SERVICE_GROUP)}
    {choice("place", "کجا انجام می‌شود", SERVICE_PLACE)}
    <label className="field"><span>اعتبار (خالی: {PRICE_LATER})</span><input inputMode="numeric" value={edit.credits} onChange={(e) => setEdit({ ...edit, credits: e.target.value })} /></label>
    {text("about", "توضیح کوتاه", 200)}
    {text("nameEn", "نام انگلیسی", 80, "ltr")}
    {text("aboutEn", "توضیح انگلیسی", 200, "ltr")}
    <label className="field"><span>جای نمایش در گروه (عدد کوچک‌تر بالاتر)</span><input inputMode="numeric" value={edit.sort} onChange={(e) => setEdit({ ...edit, sort: e.target.value })} /></label>
    <div className="row-actions">
      <button type="button" className="btn btn-primary" disabled={act.busy || !ok} onClick={save}>ذخیره</button>
      <button type="button" className="btn-ghost" onClick={() => setEdit(null)}>انصراف</button>
    </div>
  </div>;
  const open = (s: Service) => setEdit({ id: s.id, name: s.name, nameEn: s.nameEn ?? "", about: s.about ?? "", aboutEn: s.aboutEn ?? "", group: s.group, place: s.place, credits: s.credits === null ? "" : String(s.credits), sort: String(s.sort) });

  return <main className="wide">
    <h1>خدمات و قیمت اعتبار</h1>
    <ErrorNote error={error ?? act.error} />
    {can("settings.edit") && toman !== null && <CreditPrice now={toman} onSaved={load} />}
    {can("prices.edit") && !edit && <button type="button" className="btn btn-primary" onClick={() => setEdit(EMPTY)}>افزودن خدمت</button>}
    {edit && !edit.id && <section className="card">{form}</section>}
    {rows && Object.entries(SERVICE_GROUP).map(([g, label]) => { const list = rows.filter((s) => s.group === g); return list.length > 0 && <section key={g} className="service-group">
      <h2>{label}</h2>
      <ul className="plain">{list.map((s) => <li key={s.id} className="card onsite-row">
        <p><strong>{s.name}</strong>{!s.active && " · پنهان"}</p>
        <p className="small">{s.credits === null ? PRICE_LATER : `${n(s.credits)} اعتبار${toman === null ? "" : ` (${n(s.credits * toman)} تومان)`}`} · {SERVICE_PLACE[s.place]}</p>
        {s.about && <p className="muted small">{s.about}</p>}
        {can("prices.edit") && <div className="row-actions">
          <button type="button" className="btn-ghost" aria-label={`ویرایش ${s.name}`} onClick={() => open(s)}>ویرایش</button>
          <button type="button" className="btn-ghost" aria-label={`${s.active ? "پنهان کن" : "نمایش بده"}: ${s.name}`} disabled={act.busy} onClick={() => toggle(s)}>{s.active ? "پنهان کن" : "نمایش بده"}</button>
        </div>}
        {edit?.id === s.id && form}
      </li>)}</ul>
    </section>; })}
  </main>;
}
