import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, faDate } from "../api";
import { ONSITE_TOPICS, REMOTE_TOPICS, REQUEST_STATUS, REQUEST_TYPE, SAMPLE_LABEL, UNKNOWN_SERVICE } from "../fa";
import { EmptyState, StatusBadge } from "../components/ui";
import { Highlight } from "../search/Highlight";
import { SearchBox } from "../search/SearchBox";
import { SearchResults } from "../search/SearchResults";
import { useExpiredSession } from "../search/useExpiredSession";
import { useServerSearch } from "../search/useServerSearch";
import { useUrlFilters } from "../search/useUrlFilters";

interface Row { id: string; code: string; type: string; status: string; category: string; customerName: string | null; createdAt: string;
  isSample: boolean; urgent?: boolean; unclaimedAlert: boolean; assignee: { name: string } | null }

export function AdminRequests() {
  const url = useUrlFilters();
  const status = url.get("status");
  const type = url.get("type");
  const topic = url.get("topic");
  const [names, setNames] = useState<string[]>([]); // today's services; without them the older problem types still filter
  useEffect(() => { api<{ services?: { name: string }[] }>("/api/services").then((x) => setNames((x.services ?? []).map((p) => p.name))).catch(() => {}); }, []);
  const [open, setOpen] = useState(false), on = [status, type, topic].filter(Boolean).length;
  const s = useServerSearch<Row>("/api/admin/requests/search", { status, type, topic }, "requests", 20);
  useExpiredSession(s.errorStatus);
  const hl = s.mode === "exact" ? s.words : []; // typo matches have no exact span to mark
  // The banner is the queue's, not the search's: counted from the plain list of new requests (up to 200), whatever q and the filters say.
  const [alerts, setAlerts] = useState(0);
  const listing = s.state === "loading";
  useEffect(() => {
    if (listing) return;
    let live = true;
    api<Row[]>("/api/admin/requests?status=new").then((r) => { if (live && Array.isArray(r)) setAlerts(r.filter((x) => x.unclaimedAlert).length); }).catch(() => {}); // keep the last count if it fails
    return () => { live = false; };
  }, [listing]);
  return (
    <main className="wide">
      <h1>درخواست‌های مشتری</h1>
      {alerts > 0 && <div className="note bad" role="status">{alerts} درخواست بیش از ۱۵ دقیقه در صف مانده است. <Link to="/dashboard/office/requests?status=new">دیدن صف</Link></div>}
      <button type="button" className="btn-ghost filters-fold" aria-expanded={open} aria-controls="request-filters" onClick={() => setOpen(!open)}>فیلترها{on > 0 && ` (${on.toLocaleString("fa-IR")})`}</button>
      <div className="filters" id="request-filters">
        <label className="field"><span>وضعیت</span><select value={status} onChange={(e) => url.set("status", e.target.value)}>
          <option value="">همه</option>{Object.entries(REQUEST_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field"><span>نوع</span><select value={type} onChange={(e) => url.set("type", e.target.value)}>
          <option value="">همه</option>{Object.entries(REQUEST_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field"><span>نوع مشکل</span><select value={topic} onChange={(e) => url.set("topic", e.target.value)}>
          <option value="">همه</option>{[...new Set([UNKNOWN_SERVICE, ...names, ...REMOTE_TOPICS, ...ONSITE_TOPICS])].map((t) => <option key={t}>{t}</option>)}</select></label>
      </div>
      <SearchBox value={s.query} onChange={s.setQuery} onClear={s.clear} state={s.state} limitError={s.limitError} total={s.total} mode={s.mode} onRetry={s.retry} errorMessage={s.errorMessage} />
      {s.state === "idle" && s.items.length === 0 && <EmptyState icon="inbox" title="موردی نیست." />}
      {s.items.length > 0 && (
        <SearchResults busy={s.state === "loading"} hasMore={s.hasMore} onMore={s.loadMore}><div className="card table-wrap"><table className="cards-on-phone pv-table req-table">
          <thead><tr><th>کد</th><th>نوع</th><th>موضوع</th><th>مشتری</th><th>وضعیت</th><th>کارشناس</th><th>ثبت</th></tr></thead>
          <tbody>{s.items.map((r) => <tr key={r.id}>
            <td data-label="کد" className="nw"><Link to={`/dashboard/office/requests/${r.id}`} className="mono"><Highlight text={r.code} words={hl} /></Link>{r.urgent && <div><span className="badge bad">فوری</span></div>}{r.isSample && <div><span className="badge warn">{SAMPLE_LABEL}</span></div>}</td>
            <td data-label="نوع" className="nw meta">{REQUEST_TYPE[r.type]}</td><td data-label="موضوع" className="meta">{r.category}</td>
            <td data-label="مشتری" className="cust">{r.customerName ? <Highlight text={r.customerName} words={hl} /> : "—"}</td>
            <td data-label="وضعیت" className="nw"><StatusBadge domain="request" status={r.status} />{r.unclaimedAlert && <div><span className="badge bad">بیش از ۱۵ دقیقه</span></div>}</td>
            <td data-label="کارشناس" className={`meta${r.assignee ? "" : " none"}`}>{r.assignee ? r.assignee.name : "—"}</td><td data-label="ثبت" className="nw meta">{faDate(r.createdAt)}</td>
          </tr>)}</tbody>
        </table></div></SearchResults>
      )}
    </main>
  );
}
