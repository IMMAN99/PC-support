import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, faDate, faDay, faDigits, faRelative, faTime } from "../api";
import { APPOINTMENT, CONTACT, CUSTOMER_STATUS, OPEN_STATUSES, REQUEST_TOOL, REQUEST_TYPE, VISIT } from "../fa";
import { DayPicker, type Choice } from "../components/DayPicker";
import { ErrorNote, LongText, StatusBadge, useAction, useConfirm } from "../components/ui";
import { JobMoney, type CustomerMoney } from "../components/JobMoney";
import { type Handover, PlaceChoice } from "../components/PlaceChoice";

interface Detail {
  code: string; type: string; status: string; priority?: boolean; urgent?: boolean; urgentUntil?: string | null; category: string; description: string; os: string | null; tool: string | null;
  contactMethod: string | null; preferredDate: string | null; preferredSlot: string | null; visitChoice: string | null; address: string | null;
  publicNote: string | null; appointment: { kind: string; at: string } | null; createdAt: string; erased?: boolean;
  lostDay?: string | null; canChangeDay?: boolean; canCancel?: boolean;
  events: { toStatus: string; createdAt: string; byCustomer: boolean; note: string | null; timeLost?: boolean }[];
  money?: CustomerMoney; handover?: Handover | null; homeOffer?: { fee: number } | null; choiceNote?: string | null; neighbourhood?: string | null;
}

/** DES-21: the four steps a customer sees; the in-between statuses (waiting, escalated, appointment) all sit in «در حال انجام». */
const STEPS = ["ثبت شد", "کارشناس برداشت", "در حال انجام", "تمام شد"];
const STEP_OF: Record<string, number> = { new: 0, assigned: 1, in_progress: 2, waiting_customer: 2, escalated: 2, appointment_scheduled: 2, awaiting_choice: 2, resolved: 3 };

/** One of the customer's own requests: what they sent, status, history; a note while open; cancel while still new (Q-B4). */
export function CustomerRequest() {
  const { code } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [note, setNote] = useState("");
  const [choice, setChoice] = useState<Choice | null>(null);
  const [moving, setMoving] = useState(false);
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const asked = useRef(0), shown = useRef(0), busy = useRef(0);
  // the server takes this as the customer looking at the page, unless the tab is hidden; an answer older than the one on the screen is dropped
  const ask = useCallback(async () => {
    const mine = ++asked.current;
    busy.current++;
    try {
      const x = await api<Detail>(`/api/customer/requests/${code}${document.hidden ? "?hidden=1" : ""}`, { signal: AbortSignal.timeout(60_000) }); // a lost answer must not stop the asking
      if (mine > shown.current) { shown.current = mine; setD(x); }
    } finally { busy.current--; }
  }, [code]);
  const load = useCallback(() => ask().catch(setLoadError), [ask]);
  useEffect(() => { void load(); }, [load]);
  // While the request is open the page follows it by itself (a price, an answer); a failed refresh keeps what is shown.
  const open = !!d && OPEN_STATUSES.includes(d.status);
  useEffect(() => {
    if (!open) return;
    const look = () => { if (!document.hidden && !busy.current) void ask().catch(() => {}); };
    const t = setInterval(look, 15_000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, [open, ask]);

  if (loadError) return <main><ErrorNote error={loadError} /><Link to="/dashboard/my">بازگشت</Link></main>;
  if (!d) return <main><p className="muted">در حال بارگذاری…</p></main>;
  // A-46: 12 months after closing, the description, address and notes are erased; say so instead of showing blanks.
  const ERASED = "پاک شده";
  const address = d.erased && d.visitChoice === "visit" ? ERASED : d.address;

  // The sweep gives a missed fee back within a minute; from the deadline on, the page already says it was missed (accepted: still on its way back).
  const waiting = !!d.urgentUntil && new Date(d.urgentUntil).getTime() > Date.now();
  const urgentFee = d.money?.quotes.filter((q) => q.kind === "urgent_fee").at(-1);
  const missed = !waiting && !!urgentFee && d.status !== "cancelled" && (urgentFee.status === "cancelled" || urgentFee.status === "accepted");

  const prices = d.money?.quotes.filter((q) => q.kind === "job" && q.status === "sent").length ?? 0;

  const addNote = (e: FormEvent) => { e.preventDefault(); void act.run(async () => {
    await api(`/api/customer/requests/${d.code}/notes`, { method: "POST", json: { body: note.trim() } });
    setNote(""); await load();
  }); };
  const saveDay = () => void act.run(async () => {
    await api(`/api/customer/requests/${d.code}/day`, { method: "POST", json: choice! });
    setChoice(null); setMoving(false); await load();
  });
  const cancel = async () => { if (await confirm({ title: "این درخواست لغو شود؟", confirmLabel: "لغو درخواست", destructive: true })) void act.run(async () => {
    await api(`/api/customer/requests/${d.code}/cancel`, { method: "POST", json: {} }); await load();
  }); };

  return (
    <main>
      <p className="small"><Link to="/dashboard/my">→ بازگشت</Link></p>
      <div className="title-row">
        <h1><span className="mono">{d.code}</span> · {REQUEST_TYPE[d.type]}</h1>
        <StatusBadge domain="customer" status={d.status} label={d.status === "appointment_scheduled" && !d.appointment ? "منتظر تعیین وقت" : undefined} />
        {(d.urgent || d.priority) && <span className="badge warn">{d.urgent ? "فوری" : "اولویت"}</span>}
      </div>
      {d.status in STEP_OF && <ol className="stepper" aria-label="مراحل درخواست">{STEPS.map((t, i) => {
        const at = STEP_OF[d.status];
        return <li key={t} className={i <= at ? "done" : ""} aria-current={i === at ? "step" : undefined}>{t}</li>;
      })}</ol>}
      <ErrorNote error={act.error} />
      <p className="sr-only" role="status">{prices > 0 && `${faDigits(prices)} قیمت منتظر جواب توست.`}</p>
      {waiting && <div className="note ok">فوری — تا ساعت {faTime(d.urgentUntil!)} پاسخ می‌گیری</div>}
      {missed && <div className="note warn">کارشناس در زمان قول‌داده‌شده جواب نداد؛ هزینهٔ فوری {urgentFee.status === "accepted" ? "در حال برگشت است" : "برگشت"}.</div>}
      {d.publicNote && <div className="note ok">یادداشت کارشناس: {d.publicNote}</div>}
      {d.appointment && <div className="note ok">{APPOINTMENT[d.appointment.kind] ?? ""} · {faDate(d.appointment.at)}</div>}
      {d.lostDay && <div className="note warn">دفتر در آن زمان بسته است و نوبتت در {faDay(d.lostDay)} لغو شد. اینجا روز دیگری انتخاب کن یا با <a href="tel:02188972211">۰۲۱۸۸۹۷۲۲۱۱</a> تماس بگیر. خود درخواستت باز است.</div>}
      {d.status === "appointment_scheduled" && !d.appointment && !d.lostDay && d.visitChoice === "visit" && <div className="note ok">هنوز زمان آمدن کارشناس قطعی نشده؛ با تو تماس می‌گیریم.</div>}
      {d.status === "appointment_scheduled" && !d.appointment && !d.lostDay && d.visitChoice !== "visit" && <div className="note ok">روز تازه‌ات ثبت شد؛ برای قطعی کردن زمان با تو تماس می‌گیریم. تا وقتی زمان قطعی نشده، به دفتر نیا.</div>}
      {d.canChangeDay && (d.lostDay || moving ? <section className="card">
        <h2>روز تازه</h2>
        {d.appointment && <p className="small">با ثبت روز تازه، وقت فعلی‌ات آزاد می‌شود. زمان قطعی را تلفنی هماهنگ می‌کنیم.</p>}
        <DayPicker value={choice} onChange={setChoice} refresh={act.error} />
        <div className="row"><button type="button" className="btn-primary" disabled={act.busy || !choice} onClick={saveDay}>ثبت روز تازه</button>
          {moving && <button type="button" className="btn-ghost" onClick={() => setMoving(false)}>انصراف</button>}</div>
      </section> : <p><button type="button" className="btn-ghost" onClick={() => setMoving(true)}>تغییر روز نوبت</button></p>)}
      {d.status === "awaiting_choice" && d.handover && <PlaceChoice code={d.code} handover={d.handover} creditToman={d.money?.creditToman ?? 0} reload={load} />}
      {d.homeOffer && <PlaceChoice code={d.code} offer handover={d.homeOffer} creditToman={d.money?.creditToman ?? 0} reload={load} />}
      {d.money && <JobMoney code={d.code} onsite={d.type === "onsite"} handedOver={!!d.handover}
        running={["assigned", "in_progress", "waiting_customer", "appointment_scheduled"].includes(d.status)} money={d.money} reload={load} />}
      <section className="card">
        <h2>مشکل</h2>
        <p><strong>{d.category}</strong></p>
        <LongText text={d.description || (d.erased ? ERASED : "—")} />
        {d.os && <p className="small">سیستم‌عامل: {d.os}</p>}
        {d.tool && <p className="small">برنامهٔ اتصال: {REQUEST_TOOL[d.tool] ?? d.tool}</p>}
        {d.contactMethod && <p className="small">روش تماس دلخواه: {CONTACT[d.contactMethod]}</p>}
        {d.type === "onsite" && <p className="small">{[d.preferredDate, d.preferredSlot, d.visitChoice && VISIT[d.visitChoice]].filter(Boolean).join(" · ")}</p>}
        {d.neighbourhood && <p className="small">محله: {d.neighbourhood}</p>}
        {address && <p className="small">نشانی: {address}</p>}
        {d.status !== "awaiting_choice" && d.handover && <p className="small user-text">کارشناس نوشت: {d.handover.text}</p>}
        {d.choiceNote && <p className="small user-text">توضیح تو: {d.choiceNote}</p>}
        <p className="muted small">ثبت: {faDate(d.createdAt)}</p>
        {(d.canCancel ?? d.status === "new") && <button type="button" className="btn-danger-link" disabled={act.busy} onClick={() => void cancel()}>لغو</button>}
      </section>
      {OPEN_STATUSES.includes(d.status) && (
        <form className="card" onSubmit={addNote}>
          <label className="field"><span>یادداشت برای کارشناس</span>
            <textarea className="user-text" required maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button className="btn-primary" disabled={act.busy || !note.trim()}>افزودن یادداشت</button>
          {!note.trim() && <p className="why">اول یادداشت را بنویس.</p>}
        </form>
      )}
      <section className="card">
        <h2>تاریخچه</h2>
        <ol className="timeline">{d.events.map((e, i) => <li key={i}><strong>{e.byCustomer && e.toStatus !== "cancelled" && (e.note || (d.erased && d.events[i - 1]?.toStatus !== "awaiting_choice")) ? `یادداشت تو: ${e.note ?? ERASED}` : e.timeLost ? "وقت نوبت به‌خاطر تعطیلی دفتر لغو شد" : CUSTOMER_STATUS[e.toStatus]}</strong>
          {" "}<time className="muted small" dateTime={e.createdAt} title={faDate(e.createdAt)}>{faRelative(e.createdAt)}</time></li>)}</ol>
      </section>
      {dialog}
    </main>
  );
}
