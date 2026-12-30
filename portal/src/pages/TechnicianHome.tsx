import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { ageTier, api, ApiError, faAge, faDate, faTime } from "../api";
import { APPOINTMENT, REQUEST_TOOL, REQUEST_TYPE, SAMPLE_LABEL, VISIT_STAFF } from "../fa";
import { EmptyState, ErrorCard, ErrorNote, Skeleton, StatusBadge, useAction } from "../components/ui";
import { Highlight } from "../search/Highlight";
import { useLocalSearch } from "../search/useLocalSearch";
import { debtLimitNote, n, type Wallet } from "./TechnicianWallet";
import { useExpiredSession } from "../search/useExpiredSession";
import { useSession } from "../session";

interface Summary { id: string; code: string; type: string; category: string; os: string | null; tool: string | null; description: string;
  createdAt: string; isSample: boolean; escalationNote: string | null; priority?: boolean; urgent?: boolean; urgentUntil?: string | null;
  services?: string[]; handoverText?: string | null; handoverNote?: string | null; neighbourhood?: string | null; visitChoice?: string | null; preferredDate?: string | null; preferredSlot?: string | null }
/** Where and when an in-person request is: never who or the address. */
const inPerson = (r: Summary) => r.type === "onsite" ? [VISIT_STAFF[r.visitChoice ?? "office"], r.visitChoice === "visit" && `محله: ${r.neighbourhood ?? "—"}`, r.preferredDate, r.preferredSlot].filter(Boolean).join(" · ") : "";
interface Queue { isSenior: boolean; waiting: Summary[]; escalated: Summary[]; mine: { id: string; code: string; status: string } | null;
  appointments: { id: string; code: string; appointmentKind: string; appointmentAt: string | null }[]; debtLimitReached?: boolean }

/** A-06/A-22: available/away switch; while available, a heartbeat every 30 s keeps the site badge counting this technician. */
export function Availability({ compact = false }: { compact?: boolean }) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [leaveUntil, setLeaveUntil] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const loadMe = useCallback(() => api<{ available: boolean; onLeaveUntil?: string | null }>("/api/presence/me")
    .then((r) => { setAvailable(r.available); setLeaveUntil(r.onLeaveUntil ?? null); }).catch(() => setFailed(true)), []);
  const send = useCallback((value: boolean) => api<{ available: boolean }>("/api/presence/heartbeat", { method: "POST", json: { available: value } })
    .then((r) => { setAvailable(r.available); setFailed(false); window.dispatchEvent(new Event("presence-change")); })
    .catch((e) => { if (e instanceof ApiError && e.code === "ON_LEAVE") { setFailed(false); void loadMe(); } else setFailed(true); }), [loadMe]);
  useEffect(() => { void loadMe(); }, [loadMe]);
  useEffect(() => {
    if (!available) return;
    const t = setInterval(() => void send(true), 30_000);
    return () => clearInterval(t);
  }, [available, send]);
  // The leave ends on its own: re-read presence a second after it does, so the switch comes back without a reload.
  useEffect(() => {
    if (!leaveUntil) return;
    const t = setTimeout(() => void loadMe(), Math.max(0, new Date(leaveUntil).getTime() - Date.now()) + 1000);
    return () => clearTimeout(t);
  }, [leaveUntil, loadMe]);
  if (available === null && !failed) return null;
  if (compact) return (
    <span aria-live="polite">
      <button type="button" role="switch" className="switch" aria-checked={!!available} disabled={!!leaveUntil} onClick={() => void send(!available)}><span className="sw-label">در دسترس هستم</span></button>
      <span className="sr-only">{leaveUntil ? "در مرخصی هستی." : failed ? "ارتباط با سرور برقرار نشد." : available ? "روی سایت آنلاین شمرده می‌شوی." : "روی سایت شمرده نمی‌شوی."}</span>
    </span>
  );
  return (
    <section className="switch-card" data-on={!!available} aria-live="polite">
      <div>
        <p>{leaveUntil ? `تا ${faTime(leaveUntil)} در مرخصی هستی؛ روی سایت شمرده نمی‌شوی.`
          : available ? "در دسترس هستی؛ روی سایت جزو کارشناس‌های آنلاین شمرده می‌شوی." : "در دسترس نیستی؛ روی سایت شمرده نمی‌شوی."}</p>
        {failed && <p className="small">ارتباط با سرور برقرار نشد؛ وضعیتت ممکن است به‌روز نباشد.</p>}
        {available && <p className="small">تا وقتی این صفحه باز است وضعیتت هر ۳۰ ثانیه تأیید می‌شود. اگر صفحه بسته شود، بعد از ۲ دقیقه دیگر آنلاین شمرده نمی‌شوی.</p>}
      </div>
      <button type="button" role="switch" className="switch" aria-checked={!!available} disabled={!!leaveUntil} onClick={() => void send(!available)}>در دسترس هستم</button>
    </section>
  );
}

/** «فوری», with the minutes left while the promise runs. */
const urgentLabel = (until?: string | null) => {
  const left = until ? Math.ceil((new Date(until).getTime() - Date.now()) / 60000) : 0;
  return left > 0 ? `فوری · ${n(left)} دقیقه مانده` : "فوری";
};
const minutes = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));

export const TechnicianHome = () => <QueueBoard base="/dashboard/tech" />;

/** The queue body, shared by the technician home and the admin «کار فنی» page; `base` picks where request links go. */
export function QueueBoard({ base }: { base: "/dashboard/tech" | "/dashboard/office/work" }) {
  const reqBase = base === "/dashboard/tech" ? "/dashboard/tech/requests" : "/dashboard/office/requests";
  const title = base === "/dashboard/tech" ? "صف درخواست‌ها" : "کار فنی";
  const navigate = useNavigate();
  const { me } = useSession();
  const [q, setQ] = useState<Queue | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [tab, setTab] = useState<"waiting" | "escalated">("waiting");
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const act = useAction();
  useExpiredSession(loadError instanceof ApiError ? loadError.status : null);
  const shown = q && (tab === "waiting" ? q.waiting : q.escalated);
  const { box, filtered, words } = useLocalSearch(shown, (r) => [r.code, REQUEST_TYPE[r.type], r.category, r.description, r.escalationNote, r.handoverText, r.handoverNote, inPerson(r), ...(r.services ?? []), r.os, r.tool && REQUEST_TOOL[r.tool],
    r.isSample && SAMPLE_LABEL].filter(Boolean).join(" "));
  const load = useCallback(() => api<Queue>("/api/queue").then((x) => { setQ(x); setLoadError(null); }).catch((e) => { if (e instanceof ApiError && e.status === 403) setBlocked(true); else setLoadError(e); }), []);
  useEffect(() => { void load(); }, [load]);
  // pay design §11: the wallet summary (earnings, and what is owed from jobs paid directly to the technician)
  useEffect(() => { api<Wallet>("/api/technician/wallet").then((x) => setWallet(typeof x?.available === "number" ? x : null)).catch(() => {}); }, [base]);
  useEffect(() => {
    if (blocked) return; // refused: stop asking every 15 s
    const t = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => clearInterval(t);
  }, [load, blocked]);
  if (blocked) return base === "/dashboard/tech" ? <Navigate to="/dashboard/apply" replace />
    : <main><h1>{title}</h1><ErrorNote error={new ApiError(403, "FORBIDDEN", null)} /></main>;
  if (!q) return loadError
    ? <main><h1>{title}</h1><ErrorCard error={loadError} onRetry={() => { setLoadError(null); void load(); }} /></main>
    : <main><h1>{title}</h1><Skeleton /></main>;
  const list = shown!;
  const claim = (id: string) => act.run(async () => { await api(`/api/queue/${id}/claim`, { method: "POST", json: {} }); navigate(`${reqBase}/${id}`); });

  return (
    <main className="wide">
      <div className="pv-titlerow">
        <div><h1>{title}</h1>
          <p className="lead">{q.isSenior ? "کارشناس ارشد" : "کارشناس"} · هر بار فقط یک درخواست فعال. فهرست هر ۱۵ ثانیه به‌روز می‌شود.</p></div>
        {base === "/dashboard/tech" && !me?.inside && <Availability />}
      </div>
      {wallet && <div className={`note${wallet.owed > 0 ? " warn" : ""}`}>
        {wallet.owed > 0 ? `بدهی به شرکت: ${n(wallet.owed)} تومان` : `قابل برداشت: ${n(wallet.available)} تومان · در انتظار: ${n(wallet.waiting)} تومان`}
        {" "}<Link to={`${base}/wallet`}>کیف پول</Link></div>}
      {q.debtLimitReached && <div className="note warn">{debtLimitNote(wallet?.debtLimitToman ?? 2_000_000)}</div>}
      {q.mine ? (
        <section className="pv-active" aria-label="درخواست فعال تو">
          <div><span className="small">درخواست فعال تو</span>
            <p><span className="mono">{q.mine.code}</span> <StatusBadge domain="request" status={q.mine.status} /></p></div>
          <Link to={`${reqBase}/${q.mine.id}`} className="btn btn-primary">ادامهٔ کار ←</Link>
        </section>
      ) : <p className="muted pv-idle">الان درخواست فعالی نداری؛ می‌توانی یکی را از صف برداری.</p>}
      {q.isSenior && <div className="seg" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "waiting"} onClick={() => setTab("waiting")}>صف ({n(q.waiting.length)})</button>
        <button type="button" role="tab" aria-selected={tab === "escalated"} onClick={() => setTab("escalated")}>ارجاع‌شده‌ها ({n(q.escalated.length)})</button>
      </div>}
      <ErrorNote error={act.error} />
      {loadError ? <ErrorNote error={loadError} /> : null}
      {list.length > 0 && box}
      {q.mine && list.length > 0 && <p className="muted small" id="claim-why">اول درخواست فعالت را تمام کن.</p>}
      {list.length === 0 ? <EmptyState icon="inbox" title="درخواستی در صف نیست.">منتظر درخواست جدید؛ صفحه هر ۱۵ ثانیه به‌روز می‌شود.</EmptyState> : (
        <table className="pv-table pv-q">
          <thead><tr><th>کد</th><th>نوع</th><th>انتظار</th><th>مشکل</th><th><span className="sr-only">اقدام</span></th></tr></thead>
          <tbody>{filtered.map((r) => {
            const m = minutes(r.createdAt), tier = ageTier(m);
            return (
              <tr key={r.id}>
                <td data-label="کد" className="mono"><Highlight text={r.code} words={words} /></td>
                <td data-label="نوع"><span><Highlight text={REQUEST_TYPE[r.type] ?? ""} words={words} />{r.isSample && <> <span className="badge warn">{SAMPLE_LABEL}</span></>}{(r.urgent || r.priority) && <> <span className={`badge ${r.urgent ? "bad" : "warn"}`}>{r.urgent ? urgentLabel(r.urgentUntil) : "اولویت"}</span></>}</span></td>
                <td data-label="انتظار"><span className="q-age"><span data-testid="age" className={`badge ${tier}`}>{faAge(m)}{tier === "bad" && <span className="sr-only"> (خیلی منتظر مانده)</span>}{tier === "warn" && <span className="sr-only"> (دارد دیر می‌شود)</span>}</span></span></td>
                <td data-label="مشکل" className="pv-q-problem">
                  <p className="user-text q-desc">{r.description ? <Highlight text={r.description} words={words} /> : "—"}</p>
                  {r.escalationNote && <p className="small q-note">ارجاع: <Highlight text={r.escalationNote} words={words} /></p>}
                  {r.handoverText && <p className="small q-note">توضیح برای مشتری: <Highlight text={r.handoverText} words={words} /></p>}
                  {r.handoverNote && <p className="small q-note">نکته برای کارشناس حضوری: <Highlight text={r.handoverNote} words={words} /></p>}
                  {!!r.services?.length && r.services.join("، ") !== r.category && <p className="small">خدمت‌ها: <Highlight text={r.services.join("، ")} words={words} /></p>}
                  {inPerson(r) && <p className="small"><Highlight text={inPerson(r)} words={words} /></p>}
                  <p className="muted small q-meta"><Highlight text={[r.category, r.os, r.tool && REQUEST_TOOL[r.tool]].filter(Boolean).join(" · ")} words={words} /></p>
                </td>
                <td data-label=""><button type="button" className="btn-primary q-claim" disabled={act.busy || !!q.mine} aria-describedby={q.mine ? "claim-why" : undefined} onClick={() => void claim(r.id)}>برداشتن</button></td>
              </tr>
            );
          })}</tbody>
        </table>
      )}
      {q.appointments.length > 0 && <section className="card pv-appts"><h2>نوبت‌های حضوری من</h2><ul>
        {q.appointments.map((a) => <li key={a.id}><Link to={`${reqBase}/${a.id}`} className="mono">{a.code}</Link> · {APPOINTMENT[a.appointmentKind]} · {a.appointmentAt ? faDate(a.appointmentAt) : a.appointmentKind === "onsite" ? "منتظر وقت تازه" : "وقت لغو شد؛ منتظر وقت تازه"}</li>)}
      </ul></section>}
    </main>
  );
}
