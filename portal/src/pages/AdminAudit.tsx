import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, ApiError, faDate, faDigits } from "../api";
import { AUDIT_ACTIONS, AUDIT_ACTION_GROUPS, AUDIT_GROUP_LABEL, AUDIT_LABEL, ROLE_NAME, errorText } from "../fa";
import { checkQuery } from "../search/normalize";
import { EmptyState, Filters, JalaliDateFilter } from "../components/ui";
import { SearchResults } from "../search/SearchResults";
import { useExpiredSession } from "../search/useExpiredSession";
import { useServerSearch } from "../search/useServerSearch";
import { usePermissions, useSession } from "../session";
import { useUrlFilters } from "../search/useUrlFilters";

interface Row { id: string; action: string; actorId: string | null; actorName: string | null; actorRole: string | null; target: string | null;
  details: unknown; ip: string | null; createdAt: string; insideOfName?: string | null }
interface Person { id: string; name: string; role: string; username: string | null }

// The chosen person is personal, so it lives in this tab's sessionStorage like the search text (spec §9), never in the address.
const PERSON_KEY = "pp-search:audit-person";
const NAME_KEY = "pp-search:audit-person-name";
const store = (k: string, v: string | null) => { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch { /* not restored */ } };
const stored = (k: string) => { try { return sessionStorage.getItem(k) ?? ""; } catch { return ""; } };
// Better Auth ids are 32 letters and digits; audit targets are UUIDs. Only these are taken for an id without asking: a name
// or username of 8+ letters would otherwise silently become an id filter. The looser shape (what the API accepts: a pasted
// id or its first 8 characters) is offered as an explicit button.
const ID_SHAPE = /^[A-Za-z0-9_-]{8,64}$/;
const FULL_ID = /^(?:[A-Za-z0-9]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** Person box: searches users as you type; a pasted full id that matches nobody filters directly; a shorter id-like text can be chosen with a button. */
function PersonPicker({ person, onPick }: { person: { id: string; name: string }; onPick: (p: { id: string; name: string }) => void }) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<Person[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [again, setAgain] = useState(0);
  const check = checkQuery(text);
  const badRequest = error instanceof ApiError && error.status === 400 ? error.code : null;
  const words = "words" in check ? check.words : null;
  const q = words?.join(" ");
  const { refresh } = useSession();
  useEffect(() => {
    setFound(null); setError(null);
    if (q === undefined) return;
    let live = true;
    const t = setTimeout(() => {
      api<Person[]>("/api/admin/people/search", { method: "POST", json: { q } }).then((r) => {
        if (!live) return;
        const id = text.trim(); // the original case: ids are case-sensitive
        if (r.length === 0 && FULL_ID.test(id)) { onPick({ id, name: "" }); setText(""); } else setFound(r);
      }).catch((e) => { if (live) { setError(e); if (e instanceof ApiError && e.status === 401) void refresh(); } });
    }, 300);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, again]);
  return (
    <div className="field">
      <label htmlFor="audit-person" className="lbl-block">شخص</label>
      {person.id && (
        <div className="row">
          <span className="badge">{person.name || `شناسه ${person.id.slice(0, 8)}`}</span>
          <button type="button" onClick={() => onPick({ id: "", name: "" })}>پاک کردن</button>
        </div>
      )}
      <input id="audit-person" type="search" placeholder="نام، نام کاربری، ایمیل یا شناسه" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="muted small" aria-live="polite">
        {text !== "" && "error" in check && <p>{errorText(check.error === "EMPTY" ? "TOO_SHORT" : check.error)}</p>}
        {found && found.length === 0 && <p>چیزی پیدا نشد</p>}
      </div>
      {found && found.length === 0 && ID_SHAPE.test(text.trim()) && (
        <button type="button" onClick={() => { onPick({ id: text.trim(), name: "" }); setText(""); }}>فیلتر با شناسه</button>
      )}
      {error != null && <div className="note bad row" role="alert"><span>{badRequest ? errorText(badRequest) : "جستجو انجام نشد؛ دوباره امتحان کن."}</span>
        {!badRequest && <button type="button" onClick={() => setAgain((n) => n + 1)}>دوباره</button>}</div>}
      {found && found.length > 0 && <ul className="plain">{found.map((p) => (
        <li key={p.id}><button type="button" onClick={() => { onPick({ id: p.id, name: p.name }); setText(""); }}>
          {p.name} <span className="muted small">{ROLE_NAME[p.role] ?? p.role}{p.username ? ` · ${p.username}` : ""}</span></button></li>
      ))}</ul>}
    </div>
  );
}

const hasDetails = (d: unknown) => d != null && !(typeof d === "object" && Object.keys(d as object).length === 0);
/** Requests and change requests have an admin page; other targets (a user, a document), and pages that are not this person's, stay as a short id. */
const targetPage = (action: string, id: string, can: (a: string) => boolean) => action.startsWith("request.") && can("requests.view_all") ? `/dashboard/office/requests/${id}` : action.startsWith("change_request.") && can("change_requests.view") ? `/dashboard/office/change-requests/${id}` : null;

export function AdminAudit() {
  const url = useUrlFilters();
  const { can } = usePermissions();
  const action = url.get("action");
  const from = url.get("from");
  const to = url.get("to");
  const [person, setPersonState] = useState(() => ({ id: stored(PERSON_KEY), name: stored(NAME_KEY) }));
  const setPerson = (p: { id: string; name: string }) => { store(PERSON_KEY, p.id); store(NAME_KEY, p.name); setPersonState(p); };
  const s = useServerSearch<Row>("/api/admin/audit/search", { person: person.id, action, from, to }, "audit", 20);
  useExpiredSession(s.errorStatus);
  return (
    <main className="wide">
      <h1>گزارش فعالیت</h1>
      <p className="muted">این گزارش قابل ویرایش یا حذف نیست.</p>
      <Filters values={[person.id, action, from, to]}>
        {can("people.search") && <PersonPicker person={person} onPick={setPerson} />}
        <label className="field"><span>رویداد</span><select value={action} onChange={(e) => url.set("action", e.target.value)}>
          <option value="">همه</option>
          {AUDIT_ACTION_GROUPS.map((g) => <option key={g} value={g}>{AUDIT_GROUP_LABEL[g] ?? g} (همه)</option>)}
          {AUDIT_ACTIONS.map((a) => <option key={a} value={a}>{AUDIT_LABEL[a] ?? a}</option>)}</select></label>
        <JalaliDateFilter label="از تاریخ" value={from} onChange={(v) => url.set("from", v)} />
        <JalaliDateFilter label="تا تاریخ" value={to} onChange={(v) => url.set("to", v)} />
      </Filters>
      <div className="muted small" aria-live="polite">
        {s.state === "loading" && <p>در حال جستجو…</p>}
        {s.state === "empty" && <p>چیزی پیدا نشد</p>}
        {s.state === "ready" && s.total !== null && <p>{faDigits(s.total)} نتیجه</p>}
      </div>
      {s.state === "error" && <div className="note bad row" role="alert"><span>{s.errorMessage ?? "جستجو انجام نشد؛ دوباره امتحان کن."}</span>
        {!s.errorMessage && <button type="button" className="btn-ghost" onClick={s.retry}>دوباره</button>}</div>}
      {s.state === "idle" && s.items.length === 0 && <EmptyState icon="history" title="موردی نیست." />}
      {s.items.length > 0 && <SearchResults busy={s.state === "loading"} hasMore={s.hasMore} onMore={s.loadMore}><div className="card table-wrap"><table className="cards-on-phone pv-table">
        <thead><tr><th>زمان</th><th>رویداد</th><th>انجام‌دهنده</th><th>هدف</th><th>جزئیات</th><th>IP</th></tr></thead>
        <tbody>{s.items.map((r) => <tr key={r.id}>
          <td data-label="زمان" className="nw">{faDate(r.createdAt)}</td><td data-label="رویداد">{AUDIT_LABEL[r.action] ?? r.action}</td>
          <td data-label="انجام‌دهنده">{r.actorName ? r.actorName
            : r.actorId ? <><span>حساب حذف‌شده</span> <span className="mono small">{r.actorId.slice(0, 8)}</span></> : "سیستم"}{(r.insideOfName || !!(r.details as { insideOf?: string } | null)?.insideOf) && <> <span className="muted small">از داخل حساب {r.insideOfName ? faDigits(r.insideOfName) : "حذف‌شده"}</span></>}</td>
          <td data-label="هدف" className="nw">{!r.target ? "—" : <>{targetPage(r.action, r.target, can) && <><Link to={targetPage(r.action, r.target, can)!}>باز کردن</Link>{" "}</>}
            <span className="mono small muted" title={r.target}>{r.target.slice(0, 8)}</span></>}</td>
          <td data-label="جزئیات">{hasDetails(r.details) ? <details><summary>جزئیات</summary><pre className="mono small">{JSON.stringify(r.details, null, 1)}</pre></details> : ""}</td>
          <td data-label="IP" className="mono small nw">{r.ip ?? ""}</td>
        </tr>)}</tbody>
      </table></div></SearchResults>}
    </main>
  );
}
