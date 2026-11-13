import { useEffect, useState } from "react";
import { api, ApiError, faDate, faDigits } from "../api";
import { AUDIT_ACTIONS, AUDIT_ACTION_GROUPS, ROLE_NAME, errorText } from "../fa";
import { checkQuery } from "../search/normalize";
import { SearchResults } from "../search/SearchResults";
import { useExpiredSession } from "../search/useExpiredSession";
import { useServerSearch } from "../search/useServerSearch";
import { useSession } from "../session";
import { useUrlFilters } from "../search/useUrlFilters";

interface Row { id: string; action: string; actorId: string | null; actorName: string | null; actorRole: string | null; target: string | null;
  details: unknown; ip: string | null; createdAt: string }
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
      <label htmlFor="audit-person" style={{ display: "block", marginBottom: 6, fontWeight: 700, fontSize: 14 }}>شخص</label>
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

export function AdminAudit() {
  const url = useUrlFilters();
  const action = url.get("action");
  const from = url.get("from");
  const to = url.get("to");
  const [person, setPersonState] = useState(() => ({ id: stored(PERSON_KEY), name: stored(NAME_KEY) }));
  const setPerson = (p: { id: string; name: string }) => { store(PERSON_KEY, p.id); store(NAME_KEY, p.name); setPersonState(p); };
  const s = useServerSearch<Row>("/api/admin/audit/search", { person: person.id, action, from, to }, "audit");
  useExpiredSession(s.errorStatus);
  return (
    <main>
      <h1>گزارش فعالیت</h1>
      <p className="muted">این گزارش قابل ویرایش یا حذف نیست.</p>
      <div className="row">
        <PersonPicker person={person} onPick={setPerson} />
        <label className="field"><span>رویداد</span><select dir="ltr" value={action} onChange={(e) => url.set("action", e.target.value)}>
          <option value="">همه</option>
          {AUDIT_ACTION_GROUPS.map((g) => <option key={g} value={g}>{g}*</option>)}
          {AUDIT_ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}</select></label>
        <label className="field"><span>از تاریخ</span><input type="date" value={from} onChange={(e) => url.set("from", e.target.value)} /></label>
        <label className="field"><span>تا تاریخ</span><input type="date" value={to} onChange={(e) => url.set("to", e.target.value)} /></label>
      </div>
      <div className="muted small" aria-live="polite">
        {s.state === "loading" && <p>در حال جستجو…</p>}
        {s.state === "empty" && <p>چیزی پیدا نشد</p>}
        {s.state === "ready" && s.total !== null && <p>{faDigits(s.total)} نتیجه</p>}
      </div>
      {s.state === "error" && <div className="note bad row" role="alert"><span>{s.errorMessage ?? "جستجو انجام نشد؛ دوباره امتحان کن."}</span>
        {!s.errorMessage && <button type="button" onClick={s.retry}>دوباره</button>}</div>}
      {s.state === "idle" && s.items.length === 0 && <p className="muted">موردی نیست.</p>}
      {s.items.length > 0 && <SearchResults busy={s.state === "loading"} hasMore={s.hasMore} onMore={s.loadMore}><table className="cards-on-phone">
        <thead><tr><th>زمان</th><th>رویداد</th><th>انجام‌دهنده</th><th>هدف</th><th>جزئیات</th><th>IP</th></tr></thead>
        <tbody>{s.items.map((r) => <tr key={r.id}>
          <td data-label="زمان">{faDate(r.createdAt)}</td><td data-label="رویداد" className="mono">{r.action}</td>
          <td data-label="انجام‌دهنده">{r.actorName ? r.actorName
            : r.actorId ? <><span>حساب حذف‌شده</span> <span className="mono small">{r.actorId.slice(0, 8)}</span></> : "سیستم"}</td>
          <td data-label="هدف" className="mono small">{r.target?.slice(0, 8) ?? "—"}</td><td data-label="جزئیات" className="mono small">{JSON.stringify(r.details)}</td><td data-label="IP" className="mono small">{r.ip ?? ""}</td>
        </tr>)}</tbody>
      </table></SearchResults>}
    </main>
  );
}
