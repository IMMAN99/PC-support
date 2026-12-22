import { Link } from "react-router";
import { faDate } from "../api";
import { STATUS } from "../fa";
import { EmptyState, StatusBadge, PSelect } from "../components/ui";
import { Highlight } from "../search/Highlight";
import { SearchBox } from "../search/SearchBox";
import { SearchResults } from "../search/SearchResults";
import { useExpiredSession } from "../search/useExpiredSession";
import { useServerSearch } from "../search/useServerSearch";
import { useUrlFilters } from "../search/useUrlFilters";

interface Row { id: string; status: string; submittedAt: string | null; createdAt: string; user?: { name: string; email: string; isSenior: boolean } }

export function AdminApplications() {
  const url = useUrlFilters();
  const status = url.has("status") ? url.get("status") : "needs_action"; // «همه» is an explicit empty status in the address
  const s = useServerSearch<Row>("/api/admin/applications/search", { status }, "applications");
  useExpiredSession(s.errorStatus);
  const hl = s.mode === "exact" ? s.words : [];
  return (
    <main className="wide">
      <h1>درخواست‌های همکاری</h1>
      <div className="filters"><label className="field"><span>وضعیت</span>
        <PSelect size="lg" value={status} onValueChange={(v) => url.set("status", v, true)}>
          <option value="needs_action">نیازمند بررسی</option>
          <option value="">همه</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </PSelect></label></div>
      <SearchBox value={s.query} onChange={s.setQuery} onClear={s.clear} state={s.state} limitError={s.limitError} total={s.total} mode={s.mode} onRetry={s.retry} errorMessage={s.errorMessage} />
      {s.state === "idle" && s.items.length === 0 && <EmptyState icon="user" title="موردی نیست." />}
      {s.items.length > 0 && (
        <SearchResults busy={s.state === "loading"} hasMore={s.hasMore} onMore={s.loadMore}><div className="card table-wrap"><table className="cards-on-phone pv-table">
          <thead><tr><th>نام</th><th>ایمیل</th><th>وضعیت</th><th>ارسال</th><th></th></tr></thead>
          <tbody>{s.items.map((r) => <tr key={r.id}>
            <td data-label="نام">{r.user && <Highlight text={r.user.name} words={hl} />}{r.user?.isSenior && <span className="badge ok"> ارشد</span>}</td>
            <td data-label="ایمیل" className="mono nw">{r.user && <Highlight text={r.user.email} words={hl} />}</td>
            <td data-label="وضعیت" className="nw"><StatusBadge domain="application" status={r.status} /></td>
            <td data-label="ارسال" className="nw">{faDate(r.submittedAt)}</td>
            <td data-label=""><Link to={`/admin/applications/${r.id}`}>بررسی</Link></td>
          </tr>)}</tbody>
        </table></div></SearchResults>
      )}
    </main>
  );
}
