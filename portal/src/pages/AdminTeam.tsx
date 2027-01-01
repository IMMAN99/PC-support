import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, ApiError, ageTier, faAge, faDigits, faRelative, faTime } from "../api";
import { DaysOff, dayNames } from "../components/DaysOff";
import { EmptyState, ErrorCard, ErrorNote, focusOnShow, Skeleton, StatusBadge, useAction } from "../components/ui";
import { REQUEST_TYPE } from "../fa";
import { useExpiredSession } from "../search/useExpiredSession";
import { usePermissions, useSession } from "../session";

interface Person { id: string; name: string; staff: boolean; isSenior: boolean; state: string; leaveUntil: string | null; job: { id: string; code: string; since: string | null } | null;
  freeSince: string | null; lastSeenAt: string | null; notTaken: number; daysOff: number[] | null; dayOff: boolean; hasPhone: boolean; unread: number }
interface Team { waiting: { count: number; oldestAt: string | null }; free: number; people: Person[]; stopped?: { id: string; name: string; unread: number }[] }
interface Waiting { id: string; code: string; type: string; category: string }

const ORDER = ["available", "busy", "away", "on_leave", "day_off", "offline"];
const TONE = { "": "", warn: "tone-wait", bad: "tone-bad" };
const minutes = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60_000));
/** Whoever has been free longest comes first. */
const sorted = (people: Person[]) => [...people].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || (a.freeSince ?? "").localeCompare(b.freeSince ?? ""));

/** «تیم»: who is here, who is free and what waits, asked again every 15 seconds. */
export function AdminTeam() {
  const [team, setTeam] = useState<Team | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [panel, setPanel] = useState<{ id: string; kind: "assign" | "days" } | null>(null);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [request, setRequest] = useState("");
  const [done, setDone] = useState("");
  const [phone, setPhone] = useState<{ id: string; number: string } | null>(null);
  const act = useAction();
  const { me } = useSession();
  const { can } = usePermissions();
  const assigns = can("requests.assign");
  const box = useRef<HTMLDivElement>(null);
  useExpiredSession(failed instanceof ApiError ? failed.status : null);
  const load = useCallback(() => api<Team>("/api/admin/team").then((t) => { if (Array.isArray(t?.people)) setTeam(t); setFailed(null); }).catch(setFailed), []);
  useEffect(() => {
    void load();
    const look = () => { if (!document.hidden) void load(); };
    const t = setInterval(look, 15_000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", look); };
  }, [load]);
  useEffect(() => { if (panel) box.current?.querySelector<HTMLElement>("select, input")?.focus(); }, [panel]);

  const open = (id: string, kind: "assign" | "days") => {
    act.setError(null); setDone(""); setRequest("");
    if (panel?.id === id && panel.kind === kind) { setPanel(null); return; }
    setPanel({ id, kind });
    if (kind !== "assign") return;
    setWaiting([]);
    void act.run(async () => setWaiting((await Promise.all(["new", "escalated"].map((s) => api<Waiting[]>(`/api/admin/requests?status=${s}`)))).flat()));
  };
  const assign = (p: Person) => act.run(async () => {
    await api(`/api/admin/requests/${request}/assign`, { method: "POST", json: { technicianId: p.id } });
    setPanel(null); setDone(`درخواست به ${faDigits(p.name)} سپرده شد.`);
    await load();
  });
  const showPhone = (id: string) => act.run(async () => setPhone({ id, number: (await api<{ phone: string }>(`/api/admin/team/${id}/phone`, { method: "POST", json: {} })).phone }));

  const now = (p: Person) => p.job
    ? <span>{can("requests.view_all") ? <Link to={`/dashboard/office/requests/${p.job.id}`} className="mono">{p.job.code}</Link> : <span className="mono">{p.job.code}</span>}{p.job.since && <span className="muted small"> · {faAge(minutes(p.job.since))}</span>}</span>
    : p.freeSince ? <span>{minutes(p.freeSince) ? `آزاد از ${faRelative(p.freeSince)}` : "تازه آزاد شده"}</span> : <span>—</span>;
  const row = (p: Person) => {
    const name = faDigits(p.name), of = <>{" "}<span className="sr-only">{name}</span></>, shown = panel?.id === p.id ? panel.kind : null;
    return <Fragment key={p.id}>
      <tr>
        <td data-label="نام"><span><strong>{name}</strong>{p.isSenior && <> <span className="badge">ارشد</span></>}{p.staff && <> <span className="badge">دفتر</span></>}</span></td>
        <td data-label="وضعیت"><span><StatusBadge domain="team" status={p.state} />
          {p.leaveUntil && <span className="muted small"> تا {faTime(p.leaveUntil)}</span>}{p.dayOff && p.state !== "day_off" && <span className="muted small"> امروز روز تعطیلش است</span>}</span></td>
        <td data-label="الان">{now(p)}</td>
        <td data-label="آخرین حضور"><span>{p.lastSeenAt ? faRelative(p.lastSeenAt) : "—"}</span></td>
        <td data-label="امروز برنداشته"><span>{faDigits(p.notTaken)}</span></td>
        <td data-label="" className="pv-actions"><div>
          {!p.staff && !me?.inside && <Link to={`/dashboard/office/team/${p.id}`} className="btn btn-ghost">پیام{of}{p.unread > 0 && <>{" "}<span className="small">({faDigits(p.unread)} تازه)</span></>}</Link>}
          {p.hasPhone && p.id !== me?.id && (phone?.id === p.id ? <a href={`tel:${phone.number}`} className="btn btn-ghost mono" dir="ltr" ref={focusOnShow}>{faDigits(phone.number)}</a>
            : <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void showPhone(p.id)}>تماس{of}</button>)}
          {assigns && p.state !== "busy" && <button type="button" className="btn-ghost" aria-expanded={shown === "assign"} disabled={act.busy} onClick={() => open(p.id, "assign")}>واگذاری{of}</button>}
          {p.daysOff && <button type="button" className="btn-ghost" aria-expanded={shown === "days"} disabled={act.busy} onClick={() => open(p.id, "days")}>روزهای تعطیل{of}</button>}
        </div></td>
      </tr>
      {shown && <tr><td data-label="" colSpan={6}><div ref={box}>
        {shown === "days" ? <><p className="muted small">الان: {dayNames(p.daysOff ?? []) || "هیچ روزی"}. در این روزها پیامک درخواست تازه نمی‌گیرد.</p>
            <DaysOff url={`/api/admin/team/${p.id}/days-off`} days={p.daysOff ?? []} onSaved={() => void load()} /></>
          : <><label className="field mw-320"><span>درخواست</span>
              <select value={request} onChange={(e) => setRequest(e.target.value)}>
                <option value="">انتخاب کن</option>
                {waiting.map((r) => <option key={r.id} value={r.id}>{`${r.code} · ${REQUEST_TYPE[r.type] ?? ""} · ${r.category}`}</option>)}
              </select></label>
            {!act.busy && !act.error && waiting.length === 0 && <p className="muted">درخواستی در صف نیست.</p>}
            <ErrorNote error={act.error} texts={{ ONE_ACTIVE_ONLY: "این نفر همین حالا یک درخواست فعال دارد.", DEBT_LIMIT: "به خاطر بدهی به شرکت، فعلاً نمی‌شود کار تازه به او سپرد.", OWN_REQUEST: "این درخواست خود اوست؛ به همکار دیگری بسپار." }} />
            <div className="row"><button type="button" className="btn-primary" disabled={act.busy || !request} onClick={() => void assign(p)}>سپردن</button>
              <button type="button" className="btn-ghost" onClick={() => setPanel(null)}>انصراف</button></div></>}
      </div></td></tr>}
    </Fragment>;
  };
  const age = team?.waiting.oldestAt ? minutes(team.waiting.oldestAt) : null;
  return (
    <main className="wide">
      <h1>تیم</h1>
      <p className="lead">چه کسی هست، چه کسی آزاد است و چه کاری منتظر مانده. هر ۱۵ ثانیه به‌روز می‌شود.</p>
      {!team ? (failed ? <ErrorCard error={failed} onRetry={() => void load()} /> : <Skeleton />) : <>
        <section className="card row" aria-label="خلاصه">
          <span className={`badge ${team.waiting.count ? "tone-wait" : ""}`}>{faDigits(team.waiting.count)} درخواست در صف</span>
          {age !== null && <span className={`badge ${TONE[ageTier(age)]}`}>قدیمی‌ترین: {faAge(age)}</span>}
          <span className={`badge ${team.free ? "tone-ok" : ""}`}>{faDigits(team.free)} نفر آزاد</span>
        </section>
        {failed ? <ErrorNote error={failed} /> : null}
        {done && <p className="note ok" role="status" tabIndex={-1} ref={focusOnShow}>{done}</p>}
        {panel?.kind !== "assign" && <ErrorNote error={act.error} />}
        {team.people.length === 0 ? <EmptyState icon="user" title="هنوز کارشناس تأییدشده‌ای نیست." /> : <div className="card table-wrap"><table className="cards-on-phone pv-table">
          <thead><tr><th>نام</th><th>وضعیت</th><th>الان</th><th>آخرین حضور</th><th>امروز برنداشته</th><th><span className="sr-only">کارها</span></th></tr></thead>
          <tbody>{sorted(team.people).map(row)}</tbody>
        </table></div>}
        {!!team.stopped?.length && !me?.inside && <section className="card"><h2>پیام‌های کارشناس‌هایی که همکاری‌شان متوقف شده</h2>
          <ul className="plain">{team.stopped.map((p) => <li key={p.id} className="row"><Link to={`/dashboard/office/team/${p.id}`} className="btn btn-ghost">{faDigits(p.name)}</Link>{p.unread > 0 && <span className="muted small">{faDigits(p.unread)} تازه</span>}</li>)}</ul></section>}
        <p className="muted small">«امروز برنداشته» یعنی خبر درخواست وقتی رسید که آزاد بود، ولی درخواست پنج دقیقه در صف ماند. فقط یک عدد است، نه جریمه.</p>
      </>}
    </main>
  );
}
