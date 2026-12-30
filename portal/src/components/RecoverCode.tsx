import { useState, type FormEvent } from "react";
import { api, faDigits } from "../api";
import { ErrorNote, Icon, useAction } from "./ui";

/** An admin gives a worker who stands at the desk a one-time code for the «فراموشی رمز» page (login design §5). It is shown once. */
export function RecoverCode({ people }: { people: { id: string; name: string }[] }) {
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
      {people.length === 1 ? <p>برای <strong className="user-text">{people[0].name}</strong></p> : <label className="field"><span>برای چه کسی</span>
        <select required value={who} onChange={(e) => { setPicked(e.target.value); setCode(""); }}>
          <option value="">انتخاب کن</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>}
      <label className="field"><span>دلیل</span>
        <input type="text" required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <ErrorNote error={act.error} />
      {code && <div className="note ok" role="status"><strong className="mono" dir="ltr">{faDigits(code)}</strong><br />
        ۱۵ دقیقه و فقط یک بار کار می‌کند و دیگر نشان داده نمی‌شود. در صفحهٔ «فراموشی رمز عبور» «کد حضوری دارم» را بزند.</div>}
      <button className="btn-ghost" disabled={act.busy || !who}>ساختن کد</button>
    </form>
  );
}
