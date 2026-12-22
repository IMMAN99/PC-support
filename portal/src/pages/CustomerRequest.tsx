import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "glisse";
import { Link, useParams } from "react-router";
import { api, faDate, faRelative, faTime } from "../api";
import { APPOINTMENT, CONTACT, CUSTOMER_STATUS, OPEN_STATUSES, REQUEST_TOOL, REQUEST_TYPE, VISIT } from "../fa";
import { ErrorNote, LongText, StatusBadge, useAction, useConfirm } from "../components/ui";
import { JobMoney, type CustomerMoney } from "../components/JobMoney";

interface Detail {
  code: string; type: string; status: string; priority?: boolean; urgent?: boolean; urgentUntil?: string | null; category: string; description: string; os: string | null; tool: string | null;
  contactMethod: string | null; preferredDate: string | null; preferredSlot: string | null; visitChoice: string | null; address: string | null;
  publicNote: string | null; appointment: { kind: string; at: string } | null; createdAt: string; erased?: boolean;
  events: { toStatus: string; createdAt: string; byCustomer: boolean; note: string | null }[];
  money?: CustomerMoney;
}

/** DES-21: the four steps a customer sees; the in-between statuses (waiting, escalated, appointment) all sit in «در حال انجام». */
const STEPS = ["ثبت شد", "کارشناس برداشت", "در حال انجام", "تمام شد"];
const STEP_OF: Record<string, number> = { new: 0, assigned: 1, in_progress: 2, waiting_customer: 2, escalated: 2, appointment_scheduled: 2, resolved: 3 };

/** One of the customer's own requests: what they sent, status, history; a note while open; cancel while still new (Q-B4). */
export function CustomerRequest() {
  const { code } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [note, setNote] = useState("");
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const load = useCallback(() => api<Detail>(`/api/customer/requests/${code}`).then(setD).catch(setLoadError), [code]);
  useEffect(() => { void load(); }, [load]);
  // While an urgent promise runs the page follows it by itself; a failed refresh keeps what is shown.
  const promised = !!d?.urgentUntil;
  useEffect(() => {
    if (!promised) return;
    const t = setInterval(() => { if (!document.hidden) void api<Detail>(`/api/customer/requests/${code}`).then(setD).catch(() => {}); }, 15_000);
    return () => clearInterval(t);
  }, [promised, code]);

  if (loadError) return <main><ErrorNote error={loadError} /><Link to="/customer">بازگشت</Link></main>;
  if (!d) return <main><p className="muted">در حال بارگذاری…</p></main>;
  // A-46: 12 months after closing, the description, address and notes are erased; say so instead of showing blanks.
  const ERASED = "پاک شده";
  const address = d.erased && d.visitChoice === "visit" ? ERASED : d.address;

  // The sweep gives a missed fee back within a minute; from the deadline on, the page already says it was missed (accepted: still on its way back).
  const waiting = !!d.urgentUntil && new Date(d.urgentUntil).getTime() > Date.now();
  const urgentFee = d.money?.quotes.filter((q) => q.kind === "urgent_fee").at(-1);
  const missed = !waiting && !!urgentFee && d.status !== "cancelled" && (urgentFee.status === "cancelled" || urgentFee.status === "accepted");

  const addNote = (e: FormEvent) => { e.preventDefault(); void act.run(async () => {
    await api(`/api/customer/requests/${d.code}/notes`, { method: "POST", json: { body: note.trim() } });
    setNote(""); await load();
  }); };
  const cancel = async () => { if (await confirm({ title: "این درخواست لغو شود؟", confirmLabel: "لغو درخواست", destructive: true })) void act.run(async () => {
    await api(`/api/customer/requests/${d.code}/cancel`, { method: "POST", json: {} }); await load();
  }); };

  return (
    <main>
      <p className="small"><Link to="/customer">→ بازگشت</Link></p>
      <div className="title-row">
        <h1><span className="mono">{d.code}</span> · {REQUEST_TYPE[d.type]}</h1>
        <StatusBadge domain="customer" status={d.status} />
        {(d.urgent || d.priority) && <span className="badge warn">{d.urgent ? "فوری" : "اولویت"}</span>}
      </div>
      {d.status in STEP_OF && <ol className="stepper" aria-label="مراحل درخواست">{STEPS.map((t, i) => {
        const at = STEP_OF[d.status];
        return <li key={t} className={i <= at ? "done" : ""} aria-current={i === at ? "step" : undefined}>{t}</li>;
      })}</ol>}
      <ErrorNote error={act.error} />
      {waiting && <div className="note ok">فوری — تا ساعت {faTime(d.urgentUntil!)} پاسخ می‌گیری</div>}
      {missed && <div className="note warn">کارشناس در زمان قول‌داده‌شده جواب نداد؛ هزینهٔ فوری {urgentFee.status === "accepted" ? "در حال برگشت است" : "برگشت"}.</div>}
      {d.publicNote && <div className="note ok">یادداشت کارشناس: {d.publicNote}</div>}
      {d.appointment && <div className="note ok">{APPOINTMENT[d.appointment.kind] ?? ""} · {faDate(d.appointment.at)}</div>}
      {d.money && <JobMoney code={d.code} onsite={d.type === "onsite"} money={d.money} reload={load} />}
      <section className="card">
        <h2>مشکل</h2>
        <p><strong>{d.category}</strong></p>
        <LongText text={d.description || (d.erased ? ERASED : "—")} />
        {d.os && <p className="small">سیستم‌عامل: {d.os}</p>}
        {d.tool && <p className="small">برنامهٔ اتصال: {REQUEST_TOOL[d.tool] ?? d.tool}</p>}
        {d.contactMethod && <p className="small">روش تماس دلخواه: {CONTACT[d.contactMethod]}</p>}
        {d.type === "onsite" && <p className="small">{[d.preferredDate, d.preferredSlot, d.visitChoice && VISIT[d.visitChoice]].filter(Boolean).join(" · ")}</p>}
        {address && <p className="small">نشانی: {address}</p>}
        <p className="muted small">ثبت: {faDate(d.createdAt)}</p>
        {d.status === "new" && <Button destructive disabled={act.busy} onClick={() => void cancel()}>لغو</Button>}
      </section>
      {OPEN_STATUSES.includes(d.status) && (
        <form className="card" onSubmit={addNote}>
          <label className="field"><span>یادداشت برای کارشناس</span>
            <textarea className="user-text" required maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <Button type="submit" variant="filled" disabled={act.busy || !note.trim()}>افزودن یادداشت</Button>
          {!note.trim() && <p className="why">اول یادداشت را بنویس.</p>}
        </form>
      )}
      <section className="card">
        <h2>تاریخچه</h2>
        <ol className="timeline">{d.events.map((e, i) => <li key={i}><strong>{e.byCustomer && e.toStatus !== "cancelled" && (e.note || d.erased) ? `یادداشت تو: ${e.note ?? ERASED}` : CUSTOMER_STATUS[e.toStatus]}</strong>
          {" "}<time className="muted small" dateTime={e.createdAt} title={faDate(e.createdAt)}>{faRelative(e.createdAt)}</time></li>)}</ol>
      </section>
      {dialog}
    </main>
  );
}
