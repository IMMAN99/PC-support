import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, faDate, faDigits, faTime, leaveEndMs } from "../api";
import { LEAVE_ERRORS, LEAVE_STATUS } from "../fa";
import { ErrorNote, useAction } from "../components/ui";

interface LeaveItem { id: string; startsAt: string; hours: number; reason: string | null; status: string; decisionReason: string | null; createdAt: string;
  endRequestedAt: string | null; endRequestReason: string | null; endDecision: "approved" | "rejected" | null; endDecisionReason: string | null; endedAt: string | null }
const HOURS = Array.from({ length: 10 }, (_, i) => i + 1);

/** Hourly leave: the start is typed in Tehran time; during approved leave the availability switch stays off. */
export function Leave() {
  const [items, setItems] = useState<LeaveItem[] | null>(null);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [hours, setHours] = useState("1");
  const [reason, setReason] = useState("");
  const [done, setDone] = useState(false);
  const [ending, setEnding] = useState<string | null>(null); // the leave whose end-request form is open
  const [endReason, setEndReason] = useState("");
  const act = useAction();
  const load = useCallback(() => api<LeaveItem[]>("/api/technician/leave").then(setItems).catch((e) => act.setError(e)), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [load]);

  const submit = (e: FormEvent) => {
    e.preventDefault(); setDone(false);
    void act.run(async () => {
      const note = reason.trim();
      await api("/api/technician/leave", { method: "POST", json: { startsAt: `${date}T${time}:00+03:30`, hours: Number(hours), ...(note ? { reason: note } : {}) } });
      setReason(""); setDone(true); await load();
    });
  };
  const cancel = (id: string) => act.run(async () => { await api(`/api/technician/leave/${id}/cancel`, { method: "POST", json: {} }); await load(); });
  const sendEnd = (id: string) => act.run(async () => {
    const note = endReason.trim();
    await api(`/api/technician/leave/${id}/end-request`, { method: "POST", json: note ? { reason: note } : {} });
    setEnding(null); setEndReason(""); await load();
  });
  const endable = (l: LeaveItem) => l.status === "approved" && new Date(l.startsAt).getTime() <= Date.now() && leaveEndMs(l) > Date.now() && !(l.endRequestedAt && !l.endDecision);
  const cancellable = (l: LeaveItem) => l.status === "pending" || (l.status === "approved" && new Date(l.startsAt).getTime() > Date.now());

  return (
    <main>
      <h1>مرخصی</h1>
      <p className="lead">مرخصی ساعتی (۱ تا ۱۰ ساعت). ساعت‌ها به وقت تهران است. وقتی مرخصی‌ات تأیید شده و شروع شود، نمی‌توانی «در دسترس» باشی.</p>
      <ErrorNote error={act.error} texts={LEAVE_ERRORS} />
      <section className="card">
        <h2>درخواست مرخصی</h2>
        <form onSubmit={submit}>
          <label className="field"><span>تاریخ</span><input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label className="field"><span>ساعت شروع</span><input type="time" required value={time} onChange={(e) => setTime(e.target.value)} /></label>
          <label className="field"><span>مدت (ساعت)</span>
            <select value={hours} onChange={(e) => setHours(e.target.value)}>{HOURS.map((h) => <option key={h} value={h}>{faDigits(h)}</option>)}</select></label>
          <label className="field"><span>دلیل (اختیاری)</span><textarea maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button type="submit" className="btn-primary" disabled={act.busy}>ثبت درخواست مرخصی</button>
          {done && <p className="note ok" role="status">درخواستت ثبت شد؛ منتظر تأیید مدیر باش.</p>}
        </form>
      </section>
      <section className="card">
        <h2>درخواست‌های من</h2>
        {items && (items.length === 0 ? <p className="muted">هنوز درخواستی نداده‌ای.</p> : (
          <ul>{items.map((l) => (
            <li key={l.id}>
              <span className={`badge ${l.status === "approved" ? "ok" : l.status === "pending" ? "warn" : ""}`}>{LEAVE_STATUS[l.status] ?? l.status}</span>{" "}
              {faDate(l.startsAt)} · {faDigits(l.hours)} ساعت
              {l.reason && <span className="muted small"> · {l.reason}</span>}
              {l.decisionReason && <p className="small">دلیل: {l.decisionReason}</p>}
              {cancellable(l) && <> <button type="button" disabled={act.busy} onClick={() => void cancel(l.id)}>لغو</button></>}
              {l.endedAt && <p className="small">پایان زودتر تأیید شد · تا {faTime(l.endedAt)}</p>}
              {l.endRequestedAt && !l.endDecision && leaveEndMs(l) > Date.now() && <p className="small">درخواست پایان مرخصی: در انتظار تأیید</p>}
              {l.endDecision === "rejected" && <p className="small">درخواست پایان رد شد{l.endDecisionReason && <> · دلیل: {l.endDecisionReason}</>}</p>}
              {endable(l) && (ending === l.id ? (
                <div>
                  <label className="field"><span>دلیل پایان (اختیاری)</span><textarea maxLength={300} value={endReason} onChange={(e) => setEndReason(e.target.value)} /></label>
                  <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void sendEnd(l.id)}>ارسال</button>{" "}
                  <button type="button" onClick={() => setEnding(null)}>بستن</button>
                </div>
              ) : <> <button type="button" disabled={act.busy} onClick={() => { setEnding(l.id); setEndReason(""); }}>درخواست پایان مرخصی</button></>)}
            </li>
          ))}</ul>
        ))}
      </section>
    </main>
  );
}
