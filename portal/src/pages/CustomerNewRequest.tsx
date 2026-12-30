import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, ApiError } from "../api";
import { CONTACT, OS_CHOICES, REQUEST_TOOL, REQUEST_TYPE, SLOTS, VISIT } from "../fa";
import { CreditCheck, RefusalNote } from "../components/CreditCheck";
import { DayPicker, type Choice } from "../components/DayPicker";
import { PlaceMap, type Point } from "../components/PlaceMap";
import { type Chosen, fitsPlace, ServicePicker, type ServiceList } from "../components/ServicePicker";
import { ErrorNote, useAction } from "../components/ui";
import type { Profile } from "./CustomerInfo";

interface Presence { freeNow: number; urgentFeeCredits: number; urgentMinutes: number; visitFeeCredits: number; creditToman: number }
const n = (v: number) => v.toLocaleString("fa-IR");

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
  const [f, setF] = useState({ type: first, name: "", description: "", os: OS_CHOICES[0], tool: "anydesk",
    contactMethod: "phone", consent: false, urgent: false, visitChoice: "office", address: "", neighbourhood: "" });
  const [point, setPoint] = useState<Point | null>(null);
  const set = (k: keyof typeof f, v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const [list, setList] = useState<ServiceList | null>(null);
  const [chosen, setChosen] = useState<Chosen>({});
  const loadServices = () => { api<ServiceList>("/api/services").then((x) => { if (Array.isArray(x?.services)) setList(x); }).catch(() => {}); }; // without it the technician looks first
  const [choice, setChoice] = useState<Choice | null>(null);
  // Urgent option (urgent design §10): offered only while someone is free to answer; free while a plan's priority uses last.
  const [presence, setPresence] = useState<Presence | null>(null);
  const [freeUse, setFreeUse] = useState(false);
  const [known, setKnown] = useState<boolean | null>(null);   // what the credit check says about the chosen option: true = too little
  const short = known === true;
  useEffect(() => {
    loadServices();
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
  // the free way on: an old refusal no longer applies, and the keyboard goes to the choice that changed
  const pickFree = (k: "urgent" | "visitChoice", v: string | boolean, at: string) => { set(k, v); act.setError(null); document.querySelector<HTMLElement>(at)?.focus(); };
  const setType = (type: string) => set("type", type);
  const offerUrgent = f.type === "remote" && !!presence && presence.freeNow > 0 && presence.urgentFeeCredits > 0;
  const remote = f.type === "remote";
  const urgent = offerUrgent && f.urgent;
  const picked = (list?.services ?? []).filter((s) => chosen[s.id] && fitsPlace(f.type, false, s.place));
  const officeOnly = !remote && picked.some((s) => s.place === "office");
  const visitChoice = officeOnly ? "office" : f.visitChoice;
  async function submit() {
    const common = { type: f.type, name: f.name.trim(), services: picked.map((s) => ({ id: s.id, count: chosen[s.id] })), description: f.description.trim(), clientKey };
    const body = f.type === "remote"
      ? { ...common, os: f.os.trim(), tool: f.tool, contactMethod: f.contactMethod, consent: f.consent, ...(urgent ? { urgent } : {}) }
      : { ...common, preferredDay: choice!.day, preferredSlot: SLOTS[choice!.slot], visitChoice,
          ...(visitChoice === "visit" ? { address: f.address.trim(), neighbourhood: f.neighbourhood.trim(), location: point ?? undefined } : {}) };
    await act.run(async () => {
      const r = await api<{ code: string }>("/api/requests", { humanCheck: true, method: "POST", json: body })
        .catch((e) => { if (e instanceof ApiError && e.code === "INVALID_SERVICES") loadServices(); throw e; });
      navigate(`/dashboard/my/requests/${r.code}`);
    });
  }

  const send = (e: FormEvent) => { e.preventDefault(); void submit(); };
  return (
    <main className="form">
      <p className="small"><Link to="/dashboard/my">→ بازگشت</Link></p>
      <h1>درخواست جدید</h1>
      <form className="card" onSubmit={send}>
        <fieldset className="chips">
          <legend>نوع</legend>
          {Object.entries(REQUEST_TYPE).map(([k, v]) => <label key={k} className="chip">
            <input type="radio" name="type" value={k} checked={f.type === k} onChange={() => setType(k)} />{v}</label>)}
        </fieldset>
        <label className="field"><span>نام و نام خانوادگی</span>
          <input type="text" required minLength={2} maxLength={100} value={f.name} onChange={(e) => set("name", e.target.value)} /></label>
        <ServicePicker list={list} type={f.type} chosen={chosen} onChange={setChosen}
          onOnsite={() => { setType("onsite"); document.querySelector<HTMLElement>("input[name=type][value=onsite]")?.focus(); }} />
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
          <DayPicker value={choice} onChange={setChoice} refresh={act.error} />
          <fieldset className="chips">
            <legend>کجا بررسی شود؟</legend>
            {Object.entries(VISIT).map(([k, v]) => <label key={k} className="chip">
              <input type="radio" name="visit" value={k} checked={visitChoice === k} disabled={k === "visit" && officeOnly} onChange={() => set("visitChoice", k)} />{v}</label>)}
          </fieldset>
          {officeOnly && <p className="small" role="status">این کار فقط در دفتر انجام می‌شود.</p>}
          {visitChoice === "visit" && !!presence?.visitFeeCredits && <div className="note" role="status">
            <p>هزینهٔ آمدن کارشناس {n(presence.visitFeeCredits)} اعتبار ({n(presence.visitFeeCredits * presence.creditToman)} تومان) است. با ثبت درخواست، این اعتبار نگه داشته می‌شود و وقتی کارشناس رسید برداشته می‌شود. اگر پیش از آن درخواست لغو شود، برمی‌گردد؛ اگر در زمان ویزیت نباشی، برنمی‌گردد. هزینهٔ خود کار جداست.</p>
          </div>}
          {visitChoice === "visit" && !!presence?.visitFeeCredits && <CreditCheck fee={presence.visitFeeCredits} error={act.error} onKnown={setKnown}
            other={{ label: VISIT.office, onPick: () => pickFree("visitChoice", "office", "input[name=visit][value=office]") }} />}
          {visitChoice === "visit" && <><PlaceMap address={f.address} onAddress={(v) => set("address", v)} neighbourhood={f.neighbourhood} onNeighbourhood={(v) => set("neighbourhood", v)} onPoint={setPoint} />
            <label className="field"><span>محله</span>
              <input type="text" required minLength={2} maxLength={60} value={f.neighbourhood} onChange={(e) => set("neighbourhood", e.target.value)} /></label>
            <label className="field"><span>نشانی</span>
            <span className="muted small">فعلاً فقط داخل تهران</span>
            <textarea required minLength={5} maxLength={300} value={f.address} onChange={(e) => set("address", e.target.value)} /></label></>}
        </>}
        {offerUrgent && <label className="check"><input type="checkbox" id="urgent-request" checked={f.urgent} onChange={(e) => set("urgent", e.target.checked)} />
          <span>{freeUse ? "درخواست فوری — رایگان با اشتراک"
            : `درخواست فوری — ${n(presence.urgentFeeCredits)} اعتبار، کارشناس تا ${n(presence.urgentMinutes)} دقیقه جواب می‌دهد؛ اگر نه، اعتبار برمی‌گردد.`}</span></label>}
        {urgent && <CreditCheck fee={presence.urgentFeeCredits} urgent error={act.error} onKnown={setKnown} other={{ label: "بدون فوری ادامه می‌دهم", onPick: () => pickFree("urgent", false, "#urgent-request") }} />}
        <RefusalNote error={act.error} known={known} />
        <button className="btn-primary block" disabled={act.busy || short || (!remote && !choice)}>ثبت درخواست</button>
        {!remote && !choice && <p className="why">اول روز را از تقویم انتخاب کن.</p>}
        {short && <p className="why">اعتبارت کافی نیست.</p>}
      </form>
    </main>
  );
}
