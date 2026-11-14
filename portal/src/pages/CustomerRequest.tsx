import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, faDate } from "../api";
import { APPOINTMENT, CONTACT, CUSTOMER_STATUS, OPEN_STATUSES, REQUEST_TOOL, REQUEST_TYPE, VISIT } from "../fa";
import { ErrorNote, StatusBadge, useAction, useConfirm } from "../components/ui";

interface Detail {
  code: string; type: string; status: string; category: string; description: string; os: string | null; tool: string | null;
  contactMethod: string | null; preferredDate: string | null; preferredSlot: string | null; visitChoice: string | null; address: string | null;
  publicNote: string | null; appointment: { kind: string; at: string } | null; createdAt: string; erased?: boolean;
  events: { toStatus: string; createdAt: string; byCustomer: boolean; note: string | null }[];
}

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

  if (loadError) return <main><ErrorNote error={loadError} /><Link to="/customer">بازگشت</Link></main>;
  if (!d) return <main><p className="muted">در حال بارگذاری…</p></main>;
  // A-46: 12 months after closing, the description, address and notes are erased; say so instead of showing blanks.
  const ERASED = "پاک شده";
  const address = d.erased && d.visitChoice === "visit" ? ERASED : d.address;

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
      <div className="spread">
        <h1><span className="mono">{d.code}</span> · {REQUEST_TYPE[d.type]}</h1>
        <StatusBadge domain="customer" status={d.status} />
      </div>
      <ErrorNote error={act.error} />
      {d.publicNote && <div className="note ok">یادداشت کارشناس: {d.publicNote}</div>}
      {d.appointment && <div className="note ok">{APPOINTMENT[d.appointment.kind] ?? ""} · {faDate(d.appointment.at)}</div>}
      <section className="card">
        <h2>مشکل</h2>
        <p><strong>{d.category}</strong></p>
        <p>{d.description || (d.erased ? ERASED : "—")}</p>
        {d.os && <p className="small">سیستم‌عامل: {d.os}</p>}
        {d.tool && <p className="small">برنامهٔ اتصال: {REQUEST_TOOL[d.tool] ?? d.tool}</p>}
        {d.contactMethod && <p className="small">روش تماس دلخواه: {CONTACT[d.contactMethod]}</p>}
        {d.type === "onsite" && <p className="small">{[d.preferredDate, d.preferredSlot, d.visitChoice && VISIT[d.visitChoice]].filter(Boolean).join(" · ")}</p>}
        {address && <p className="small">نشانی: {address}</p>}
        <p className="muted small">ثبت: {faDate(d.createdAt)}</p>
        {d.status === "new" && <button type="button" className="btn-danger-link" disabled={act.busy} onClick={() => void cancel()}>لغو</button>}
      </section>
      {OPEN_STATUSES.includes(d.status) && (
        <form className="card" onSubmit={addNote}>
          <label className="field"><span>یادداشت برای کارشناس</span>
            <textarea required maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button className="btn-primary" disabled={act.busy || !note.trim()}>افزودن یادداشت</button>
        </form>
      )}
      <section className="card">
        <h2>تاریخچه</h2>
        <ol className="timeline">{d.events.map((e, i) => <li key={i}>{faDate(e.createdAt)} · {e.byCustomer && e.toStatus !== "cancelled" && (e.note || d.erased) ? `یادداشت تو: ${e.note ?? ERASED}` : CUSTOMER_STATUS[e.toStatus]}</li>)}</ol>
      </section>
      {dialog}
    </main>
  );
}
