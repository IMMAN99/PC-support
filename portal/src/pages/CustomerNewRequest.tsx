import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, ApiError } from "../api";
import { CONTACT, OS_CHOICES, ONSITE_TOPICS, REMOTE_TOPICS, REQUEST_TOOL, REQUEST_TYPE, SLOTS, VISIT } from "../fa";
import { ErrorNote, useAction } from "../components/ui";
import type { Profile } from "./CustomerInfo";

interface Presence { freeNow: number; urgentFeeCredits: number; urgentMinutes: number; visitFeeCredits: number }
const n = (v: number) => v.toLocaleString("fa-IR");
const CREDIT_TOMAN = 7000; // shortcut: display only, as in JobMoney.tsx; keep in step with backend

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
    contactMethod: "phone", consent: false, urgent: false, preferredDate: "", preferredSlot: SLOTS[0], visitChoice: "office", address: "" });
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  // Urgent option (urgent design §10): offered only while someone is free to answer; free while a plan's priority uses last.
  const [presence, setPresence] = useState<Presence | null>(null);
  const [freeUse, setFreeUse] = useState(false);
  useEffect(() => {
    api<Presence>("/api/presence").then(setPresence).catch(() => {});
    api<{ active: { priorityUsed: number; priorityLimit: number } | null }>("/api/customer/plan").then((x) => setFreeUse(!!x.active && x.active.priorityUsed < x.active.priorityLimit)).catch(() => {});
  }, []);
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
  const offerUrgent = f.type === "remote" && !!presence && presence.freeNow > 0 && presence.urgentFeeCredits > 0;
  async function submit(urgent: boolean) {
    const common = { type: f.type, name: f.name.trim(), category: f.category, description: f.description.trim(), clientKey };
    const body = f.type === "remote"
      ? { ...common, os: f.os.trim(), tool: f.tool, contactMethod: f.contactMethod, consent: f.consent, ...(urgent ? { urgent } : {}) }
      : { ...common, preferredDate: f.preferredDate.trim() || undefined, preferredSlot: f.preferredSlot, visitChoice: f.visitChoice,
          address: f.visitChoice === "visit" ? f.address.trim() : undefined };
    await act.run(async () => {
      const r = await api<{ code: string }>("/api/requests", { humanCheck: true, method: "POST", json: body });
      navigate(`/customer/requests/${r.code}`);
    });
  }

  const remote = f.type === "remote";
  const urgent = offerUrgent && f.urgent;
  const send = (e: FormEvent) => { e.preventDefault(); void submit(urgent); };
  const short = urgent && act.error instanceof ApiError && act.error.code === "NOT_ENOUGH_CREDITS";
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
          {f.visitChoice === "visit" && !!presence?.visitFeeCredits && <div className="note" role="status">
            <p>هزینهٔ آمدن کارشناس {n(presence.visitFeeCredits)} اعتبار ({n(presence.visitFeeCredits * CREDIT_TOMAN)} تومان) است. با ثبت درخواست، این اعتبار نگه داشته می‌شود و وقتی کارشناس رسید برداشته می‌شود. اگر پیش از آن درخواست لغو شود، برمی‌گردد؛ اگر در زمان ویزیت نباشی، برنمی‌گردد. هزینهٔ خود کار جداست.</p>
            <Link to="/customer/credits" target="_blank">خرید اعتبار</Link>
          </div>}
          {f.visitChoice === "visit" && <label className="field"><span>نشانی</span>
            <span className="muted small">فعلاً فقط داخل تهران</span>
            <textarea required minLength={5} maxLength={300} value={f.address} onChange={(e) => set("address", e.target.value)} /></label>}
        </>}
        {offerUrgent && <label className="check"><input type="checkbox" checked={f.urgent} onChange={(e) => set("urgent", e.target.checked)} />
          <span>{freeUse ? "درخواست فوری — رایگان با اشتراک"
            : `درخواست فوری — ${n(presence.urgentFeeCredits)} اعتبار، کارشناس تا ${n(presence.urgentMinutes)} دقیقه جواب می‌دهد؛ اگر نه، اعتبار برمی‌گردد.`}</span></label>}
        {short ? <div className="note warn" role="alert">
          <p>اعتبارت برای درخواست فوری کافی نیست.</p>
          <div className="row"><Link to="/customer/credits" target="_blank">خرید اعتبار</Link>
            <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => { set("urgent", false); void submit(false); }}>ارسال بدون فوری</button></div>
        </div> : <ErrorNote error={act.error} />}
        <button className="btn-primary block" disabled={act.busy}>ثبت درخواست</button>
      </form>
    </main>
  );
}
