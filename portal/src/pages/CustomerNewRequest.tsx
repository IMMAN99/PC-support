import { useEffect, useState, type FormEvent } from "react";
import { Button } from "glisse";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api } from "../api";
import { CONTACT, OS_CHOICES, ONSITE_TOPICS, REMOTE_TOPICS, REQUEST_TOOL, REQUEST_TYPE, SLOTS, VISIT } from "../fa";
import { ErrorNote, useAction } from "../components/ui";
import type { Profile } from "./CustomerInfo";

/** The website's remote and in-person forms, pre-filled from the profile. Signed in, so no code; the server takes the phone from the session. */
export function CustomerNewRequest() {
  const navigate = useNavigate();
  const act = useAction();
  const [params] = useSearchParams();
  const [p, setP] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const first = params.get("type") === "onsite" ? "onsite" : "remote";   // DES-18: the welcome choices link here
  // One key per filled form: a retry after a lost answer finds the request already made instead of making a second (audit F-22).
  const [clientKey] = useState(() => crypto.randomUUID());
  const [f, setF] = useState({ type: first, name: "", category: (first === "remote" ? REMOTE_TOPICS : ONSITE_TOPICS)[0], description: "", os: OS_CHOICES[0], tool: "anydesk",
    contactMethod: "phone", consent: false, preferredDate: "", preferredSlot: SLOTS[0], visitChoice: "office", address: "" });
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  useEffect(() => {
    api<Profile>("/api/customer/me").then((x) => {
      setP(x);
      setF((o) => ({ ...o, name: x.name === x.phone ? "" : x.name, contactMethod: x.contactMethod ?? o.contactMethod, address: x.address ?? "" }));
    }).catch(setLoadError);
  }, []);

  if (loadError) return <main><ErrorNote error={loadError} /></main>;
  if (!p) return <main><p className="muted">در حال بارگذاری…</p></main>;

  const pickDevice = (id: string) => {
    const dev = p.devices.find((x) => x.id === id);
    if (dev) setF((o) => ({ ...o, os: dev.os || o.os, tool: dev.tool }));
  };
  const setType = (type: string) => setF((o) => ({ ...o, type, category: (type === "remote" ? REMOTE_TOPICS : ONSITE_TOPICS)[0] }));
  async function send(e: FormEvent) {
    e.preventDefault();
    const common = { type: f.type, name: f.name.trim(), category: f.category, description: f.description.trim(), clientKey };
    const body = f.type === "remote"
      ? { ...common, os: f.os.trim(), tool: f.tool, contactMethod: f.contactMethod, consent: f.consent }
      : { ...common, preferredDate: f.preferredDate.trim() || undefined, preferredSlot: f.preferredSlot, visitChoice: f.visitChoice,
          address: f.visitChoice === "visit" ? f.address.trim() : undefined };
    await act.run(async () => {
      const r = await api<{ code: string }>("/api/requests", { humanCheck: true, method: "POST", json: body });
      navigate(`/customer/requests/${r.code}`);
    });
  }

  const remote = f.type === "remote";
  return (
    <main className="form">
      <p className="small"><Link to="/customer">→ بازگشت</Link></p>
      <h1>درخواست جدید</h1>
      <form className="card" onSubmit={send}>
        <fieldset className="chips">
          <legend>نوع</legend>
          {Object.entries(REQUEST_TYPE).map(([k, v]) => <label key={k} className="chip">
            <input type="radio" name="type" value={k} checked={f.type === k} onChange={() => setType(k)} />{v}</label>)}
        </fieldset>
        <label className="field"><span>نام و نام خانوادگی</span>
          <input type="text" required minLength={2} maxLength={100} value={f.name} onChange={(e) => set("name", e.target.value)} /></label>
        <label className="field"><span>موضوع</span>
          <select value={f.category} onChange={(e) => set("category", e.target.value)}>
            {(remote ? REMOTE_TOPICS : ONSITE_TOPICS).map((t) => <option key={t}>{t}</option>)}</select></label>
        {remote ? <>
          {p.devices.length > 0 && <label className="field"><span>دستگاه</span>
            <select defaultValue="" onChange={(e) => pickDevice(e.target.value)}>
              <option value="">—</option>{p.devices.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>}
          <div className="grid2">
            <label className="field"><span>سیستم‌عامل</span>
              <input type="text" list="os-choices" required minLength={2} maxLength={60} value={f.os} onChange={(e) => set("os", e.target.value)} /></label>
            <label className="field"><span>برنامهٔ اتصال</span>
              <select value={f.tool} onChange={(e) => set("tool", e.target.value)}>
                {Object.entries(REQUEST_TOOL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          </div>
          <datalist id="os-choices">{OS_CHOICES.map((o) => <option key={o} value={o} />)}</datalist>
          <label className="field"><span>مشکلت را کوتاه بنویس</span>
            <textarea maxLength={1000} value={f.description} onChange={(e) => set("description", e.target.value)} /></label>
          <label className="field"><span>روش تماس دلخواه</span>
            <select value={f.contactMethod} onChange={(e) => set("contactMethod", e.target.value)}>
              {Object.entries(CONTACT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="check"><input type="checkbox" required checked={f.consent} onChange={(e) => set("consent", e.target.checked)} />
            <span>اجازه می‌دهم کارشناس پشتیبان پی‌سی برای حل این مشکل، با تأیید خودم از راه دور به سیستمم وصل شود. هر وقت بخواهم می‌توانم اتصال را قطع کنم.</span></label>
        </> : <>
          <label className="field"><span>مشکلت را بنویس</span>
            <textarea maxLength={1000} value={f.description} onChange={(e) => set("description", e.target.value)} /></label>
          <div className="grid2">
            <label className="field"><span>روز پیشنهادی</span>
              <input type="text" maxLength={40} value={f.preferredDate} onChange={(e) => set("preferredDate", e.target.value)} /></label>
            <label className="field"><span>ساعت پیشنهادی</span>
              <select value={f.preferredSlot} onChange={(e) => set("preferredSlot", e.target.value)}>
                {SLOTS.map((s) => <option key={s}>{s}</option>)}</select></label>
          </div>
          <fieldset className="chips">
            <legend>کجا بررسی شود؟</legend>
            {Object.entries(VISIT).map(([k, v]) => <label key={k} className="chip">
              <input type="radio" name="visit" value={k} checked={f.visitChoice === k} onChange={() => set("visitChoice", k)} />{v}</label>)}
          </fieldset>
          {f.visitChoice === "visit" && <label className="field"><span>نشانی</span>
            <span className="muted small">فعلاً فقط داخل تهران</span>
            <textarea required minLength={5} maxLength={300} value={f.address} onChange={(e) => set("address", e.target.value)} /></label>}
        </>}
        <ErrorNote error={act.error} />
        <Button type="submit" className="block" variant="filled" disabled={act.busy}>ثبت درخواست</Button>
      </form>
    </main>
  );
}
