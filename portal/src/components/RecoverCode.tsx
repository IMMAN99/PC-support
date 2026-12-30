import { useState, type FormEvent } from "react";
import { api, ApiError, faDigits, latinDigits } from "../api";
import { FreshError } from "./FreshError";
import { CodeInput, Icon, useAction } from "./ui";

type People = { id: string; name: string }[];
const Who = ({ people, who, onPick, disabled }: { people: People; who: string; onPick: (id: string) => void; disabled?: boolean }) => (people.length === 1 ? <p>برای <strong className="user-text">{people[0].name}</strong></p> : <label className="field"><span>برای چه کسی</span>
  <select required disabled={disabled} value={who} onChange={(e) => onPick(e.target.value)}>
    <option value="">انتخاب کن</option>
    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
  </select></label>);

/** An admin gives a worker who stands at the desk a one-time code for the «فراموشی رمز» page (login design §5). It is shown once. */
export function RecoverCode({ people }: { people: People }) {
  const [picked, setPicked] = useState(""), who = people.length === 1 ? people[0].id : picked;
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const act = useAction();
  if (people.length === 0) return null;
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setCode("");
    await act.run(async () => { setCode((await api<{ code: string }>(`/api/admin/people/${who}/recover`, { method: "POST", json: { reason } })).code); setReason(""); });
  }
  return (
    <form onSubmit={onSubmit} className="card form-card">
      <h2><Icon name="shield" />کد بازیابی حضوری</h2>
      <p className="muted small">فقط وقتی خود شخص روبه‌رویت است و هیچ راه دیگری برای رمز تازه ندارد. کارت شناسایی‌اش را ببین.</p>
      <Who people={people} who={who} onPick={(id) => { setPicked(id); setCode(""); }} />
      <label className="field"><span>دلیل</span>
        <input type="text" required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <FreshError error={act.error} />
      {code && <div className="note ok" role="status"><strong className="mono" dir="ltr">{faDigits(code)}</strong><br />
        ۱۵ دقیقه و فقط یک بار کار می‌کند و دیگر نشان داده نمی‌شود. در صفحهٔ «فراموشی رمز عبور» «کد حضوری دارم» را بزند.</div>}
      <button className="btn-ghost" disabled={act.busy || !who}>ساختن کد</button>
    </form>
  );
}

/** The same person, but the old phone is gone: the admin writes the new number, and the code texted to it saves it. */
export function DeskNumber({ people, onDone }: { people: People; onDone?: () => void }) {
  const [picked, setPicked] = useState(""), who = people.length === 1 ? people[0].id : picked;
  const [f, setF] = useState({ phone: "", reason: "" }), [code, setCode] = useState("");
  const [sent, setSent] = useState(false), [done, setDone] = useState(false), [taken, setTaken] = useState(false);
  const act = useAction();
  if (people.length === 0) return null;
  const phone = latinDigits(f.phone.trim());
  const post = (path: string, json: object) => api(`/api/admin/people/${who}/${path}`, { method: "POST", json: { phone, reason: f.reason, ...json } });
  const ask = () => act.run(async () => { setDone(false); setTaken(false); setCode(""); await post("number", {}); setSent(true); });
  const save = () => act.run(async () => {
    try { await post("number/confirm", { code }); }
    catch (e) { if (e instanceof ApiError && e.code === "MOBILE_TAKEN") { setSent(false); setTaken(true); return; } throw e; }   // its code is spent: another number, or free this one
    setSent(false); setDone(true); setPicked(""); setF({ phone: "", reason: "" }); onDone?.();
  });
  return (
    <form onSubmit={(e) => { e.preventDefault(); void (sent ? save() : ask()); }} className="card form-card">
      <h2><Icon name="phone" />شمارهٔ تازه، حضوری</h2>
      <p className="muted small">فقط وقتی خود شخص روبه‌رویت است و شمارهٔ قبلی‌اش را ندارد. کارت شناسایی‌اش را ببین. کد به شمارهٔ تازه پیامک می‌شود و او آن را برایت می‌خواند.</p>
      <Who people={people} who={who} disabled={sent} onPick={(id) => { setPicked(id); setDone(false); }} />
      <label className="field"><span>شمارهٔ تازه</span>
        <input type="tel" dir="ltr" inputMode="numeric" autoComplete="off" required maxLength={11} readOnly={sent} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
      <label className="field"><span>دلیل</span>
        <input type="text" required minLength={3} maxLength={500} readOnly={sent} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></label>
      {sent && <div className="field"><span>کدی که به شمارهٔ تازه پیامک شد</span><CodeInput label="کد شمارهٔ تازه" value={code} onChange={setCode} autoFocus /></div>}
      <FreshError error={act.error} />
      {taken && <div className="note bad" role="alert">این شماره به حساب دیگری وصل است. اگر خودش با این شماره حساب مشتری ساخته، اول وارد آن شود و در «اطلاعات من» حذفش کند.</div>}
      {done && <div className="note ok" role="status">شماره عوض شد و از همهٔ دستگاه‌ها خارج شد. حالا با رمز و کد پیامکی شمارهٔ تازه وارد می‌شود.</div>}
      <div className="row">
        <button className="btn-ghost" disabled={act.busy || !who || (sent && code.length < 6)}>{sent ? "ثبت شماره" : "فرستادن کد"}</button>
        {sent && <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => { setSent(false); setCode(""); act.setError(null); }}>برگشت</button>}
      </div>
    </form>
  );
}
