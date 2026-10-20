import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { api, ApiError, faDate } from "../api";
import { APPOINTMENT, REQUEST_STATUS, REQUEST_TOOL, REQUEST_TYPE, SAMPLE_LABEL } from "../fa";
import { ErrorNote, useAction } from "../components/ui";

interface Summary { id: string; code: string; type: string; category: string; os: string | null; tool: string | null; description: string;
  createdAt: string; isSample: boolean; escalationNote: string | null }
interface Queue { isSenior: boolean; waiting: Summary[]; escalated: Summary[]; mine: { id: string; code: string; status: string } | null;
  appointments: { id: string; code: string; appointmentKind: string; appointmentAt: string }[] }

/** A-06/A-22: available/away switch; while available, a heartbeat every 30 s keeps the site badge counting this technician. */
function Availability() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const send = useCallback((value: boolean) => api<{ available: boolean }>("/api/presence/heartbeat", { method: "POST", json: { available: value } })
    .then((r) => { setAvailable(r.available); setFailed(false); }).catch(() => setFailed(true)), []);
  useEffect(() => { void api<{ available: boolean }>("/api/presence/me").then((r) => setAvailable(r.available)).catch(() => setFailed(true)); }, []);
  useEffect(() => {
    if (!available) return;
    const t = setInterval(() => void send(true), 30_000);
    return () => clearInterval(t);
  }, [available, send]);
  if (available === null && !failed) return null;
  return (
    <section className={`note ${available ? "ok" : "warn"}`} aria-live="polite">
      <div className="spread">
        <span>{available ? "در دسترس هستی؛ روی سایت جزو کارشناس‌های آنلاین شمرده می‌شوی." : "در دسترس نیستی؛ روی سایت شمرده نمی‌شوی."}</span>
        <button type="button" className={available ? "btn-ghost" : "btn-primary"} aria-pressed={!!available} onClick={() => void send(!available)}>
          {available ? "در دسترس نیستم" : "در دسترس هستم"}
        </button>
      </div>
      {failed && <p className="small">ارتباط با سرور برقرار نشد؛ وضعیتت ممکن است به‌روز نباشد.</p>}
      {available && <p className="small">تا وقتی این صفحه باز است وضعیتت هر ۳۰ ثانیه تأیید می‌شود. اگر صفحه بسته شود، بعد از ۲ دقیقه دیگر آنلاین شمرده نمی‌شوی.</p>}
    </section>
  );
}

const minutes = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));

export function TechnicianHome() {
  const navigate = useNavigate();
  const [q, setQ] = useState<Queue | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [tab, setTab] = useState<"waiting" | "escalated">("waiting");
  const act = useAction();
  const load = useCallback(() => api<Queue>("/api/queue").then(setQ).catch((e) => { if (e instanceof ApiError && e.status === 403) setBlocked(true); }), []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => clearInterval(t);
  }, [load]);
  if (blocked) return <Navigate to="/apply" replace />;
  if (!q) return <main><p className="muted">در حال بارگذاری…</p></main>;
  const list = tab === "waiting" ? q.waiting : q.escalated;
  const claim = (id: string) => act.run(async () => { await api(`/api/queue/${id}/claim`, { method: "POST", json: {} }); navigate(`/technician/requests/${id}`); });

  return (
    <main>
      <h1>صف درخواست‌ها</h1>
      <Availability />
      <p className="lead">{q.isSenior ? "کارشناس ارشد" : "کارشناس"} · هر بار فقط یک درخواست فعال. فهرست هر ۱۵ ثانیه به‌روز می‌شود.</p>
      {q.mine ? (
        <div className="note ok">درخواست فعال تو: <Link to={`/technician/requests/${q.mine.id}`} className="mono">{q.mine.code}</Link> · {REQUEST_STATUS[q.mine.status]}</div>
      ) : <div className="note warn">الان درخواست فعالی نداری؛ می‌توانی یکی را از صف برداری.</div>}
      {q.appointments.length > 0 && <section className="card"><h2>نوبت‌های حضوری من</h2><ul>
        {q.appointments.map((a) => <li key={a.id}><Link to={`/technician/requests/${a.id}`} className="mono">{a.code}</Link> · {APPOINTMENT[a.appointmentKind]} · {faDate(a.appointmentAt)}</li>)}
      </ul></section>}
      {q.isSenior && <div className="row" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "waiting"} className={tab === "waiting" ? "btn-primary" : "btn-ghost"} onClick={() => setTab("waiting")}>صف ({q.waiting.length})</button>
        <button type="button" role="tab" aria-selected={tab === "escalated"} className={tab === "escalated" ? "btn-primary" : "btn-ghost"} onClick={() => setTab("escalated")}>ارجاع‌شده‌ها ({q.escalated.length})</button>
      </div>}
      <ErrorNote error={act.error} />
      {list.length === 0 ? <p className="muted">درخواستی در صف نیست.</p> : list.map((r) => (
        <section className="card" key={r.id}>
          <div className="spread">
            <h3><span className="mono">{r.code}</span> · {REQUEST_TYPE[r.type]} · {r.category}</h3>
            <span className="row">{r.isSample && <span className="badge warn">{SAMPLE_LABEL}</span>}<span className={`badge ${minutes(r.createdAt) >= 15 ? "bad" : ""}`}>{minutes(r.createdAt)} دقیقه</span></span>
          </div>
          <p>{r.description || "—"}</p>
          {r.escalationNote && <p className="small">ارجاع: {r.escalationNote}</p>}
          <p className="muted small">{[r.os, r.tool && REQUEST_TOOL[r.tool]].filter(Boolean).join(" · ")}</p>
          <button type="button" className="btn-primary" disabled={act.busy || !!q.mine} onClick={() => void claim(r.id)}>برداشتن</button>
        </section>
      ))}
    </main>
  );
}
