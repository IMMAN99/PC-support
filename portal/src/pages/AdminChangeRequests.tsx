import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { api, faDate } from "../api";
import { CR_STATUS, CR_SUBJECT } from "../fa";
import { Card, EmptyState, ErrorNote, StatusBadge, useAction, useConfirm } from "../components/ui";
import { usePermissions } from "../session";
import { Highlight } from "../search/Highlight";
import { useLocalSearch } from "../search/useLocalSearch";

interface Row {
  id: string; subject: string; note: string; newName: string | null; hasFile: boolean; status: string; reason: string | null;
  createdAt: string; decidedAt: string | null; user: { id: string; name: string; email: string };
}
interface Detail extends Row { currentName: string; currentDocuments: { id: string; createdAt: string }[] }

/** The part of `a` and of `b` that differs once the shared start and end are cut off. */
export function diffParts(a: string, b: string) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const cut = (x: string) => [x.slice(0, i), x.slice(i, x.length - j), x.slice(x.length - j)] as const;
  return [cut(a), cut(b)] as const;
}
function Marked({ parts }: { parts: readonly [string, string, string] }) {
  return <>{parts[0]}{parts[1] && (parts[0] || parts[2]) ? <mark>{parts[1]}</mark> : parts[1]}{parts[2]}</>;
}

/** Open requests first (the server sorts); decided ones stay for reference. */
export function AdminChangeRequests() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<Row[]>("/api/admin/change-requests").then(setRows).catch(setError); }, []);
  const { box, filtered, words } = useLocalSearch(rows, (r) => [r.user.name, CR_SUBJECT[r.subject] ?? r.subject, CR_STATUS[r.status], faDate(r.createdAt)].join(" "));
  return (
    <main className="wide">
      <h1>درخواست‌های اصلاح</h1>
      <ErrorNote error={error} />
      {rows && rows.length > 0 && box}
      {rows && (rows.length === 0 ? <EmptyState icon="list" title="موردی نیست." /> : filtered.length > 0 && (
        <div className="card table-wrap"><table className="cards-on-phone pv-table">
          <thead><tr><th>کارشناس</th><th>موضوع</th><th>وضعیت</th><th>زمان</th><th></th></tr></thead>
          <tbody>{filtered.map((r) => <tr key={r.id}>
            <td data-label="کارشناس"><Highlight text={r.user.name} words={words} /></td>
            <td data-label="موضوع"><Highlight text={CR_SUBJECT[r.subject] ?? r.subject} words={words} /></td>
            <td data-label="وضعیت" className="nw"><StatusBadge domain="change" status={r.status} label={<Highlight text={CR_STATUS[r.status] ?? ""} words={words} />} /></td>
            <td data-label="زمان" className="nw"><Highlight text={faDate(r.createdAt)} words={words} /></td>
            <td data-label=""><Link to={`/dashboard/office/change-requests/${r.id}`}>بررسی</Link></td>
          </tr>)}</tbody>
        </table></div>
      ))}
    </main>
  );
}

export function AdminChangeRequest() {
  const { id } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [newName, setNewName] = useState("");
  const [reason, setReason] = useState("");
  const act = useAction();
  const { can } = usePermissions();
  const { confirm, dialog } = useConfirm();
  const load = useCallback(() => api<Detail>(`/api/admin/change-requests/${id}`).then((x) => { setD(x); setNewName(x.newName ?? ""); }).catch(setLoadError), [id]);
  useEffect(() => { void load(); }, [load]);
  if (loadError) return <main><ErrorNote error={loadError} /></main>;
  if (!d) return <main><p className="muted">در حال بارگذاری…</p></main>;
  const post = (path: string, json: unknown) => act.run(async () => { await api(`/api/admin/change-requests/${d.id}/${path}`, { method: "POST", json }); setReason(""); await load(); });
  const isName = d.subject === "name";
  return (
    <main>
      <p className="small"><Link to="/dashboard/office/change-requests">→ بازگشت به فهرست</Link></p>
      <div className="spread"><h1>{CR_SUBJECT[d.subject] ?? d.subject} · {d.user.name}</h1><StatusBadge domain="change" status={d.status} /></div>
      <p className="muted small">{d.user.email} · {faDate(d.createdAt)}</p>
      <ErrorNote error={act.error} />

      <Card title="درخواست" icon="list">
        <p className="user-text">{d.note}</p>
        {isName && d.newName && (() => { const [from, to] = diffParts(d.currentName, d.newName); return (
          <div className="diff">
            <div className="diff-col"><span className="muted small">نام فعلی</span><strong className="user-text"><Marked parts={from} /></strong></div>
            <div className="diff-col"><span className="muted small">نام درخواستی</span><strong className="user-text"><Marked parts={to} /></strong></div>
          </div>); })()}
        {isName && !d.newName && <p>نام فعلی: <strong className="user-text">{d.currentName}</strong></p>}
        {d.hasFile && <p><a href={`/api/admin/change-requests/${d.id}/file`} target="_blank" rel="noreferrer">مشاهدهٔ فایل جدید</a></p>}
        {!isName && can("documents.view") && d.currentDocuments.map((doc) =>
          <p key={doc.id}><a href={`/api/admin/documents/${doc.id}`} target="_blank" rel="noreferrer">مشاهدهٔ مدرک فعلی</a> <span className="muted small">· {faDate(doc.createdAt)}</span></p>)}
        {!isName && d.currentDocuments.length === 0 && <p className="muted small">مدرک فعلی از این نوع ثبت نشده.</p>}
        <p className="muted small">هر بار مشاهدهٔ فایل در گزارش فعالیت ثبت می‌شود.</p>
      </Card>

      {d.status === "open" ? can("change_requests.decide") && (
        <Card title="تصمیم" icon="shield">
          {isName && <label className="field"><span>نام جدید</span>
            <input type="text" required minLength={3} maxLength={100} value={newName} onChange={(e) => setNewName(e.target.value)} /></label>}
          <div className="row">
            <button type="button" className="btn-primary" disabled={act.busy || (isName && newName.trim().length < 3)} onClick={async () => {
              if (await confirm({ title: isName ? `نام به «${newName.trim()}» تغییر کند؟` : "مدرک جدید جایگزین مدرک فعلی شود؟", confirmLabel: "تأیید" })) void post("approve", isName ? { newName: newName.trim() } : {});
            }}>تأیید</button>
          </div>
          <label className="field mt-16"><span>دلیل رد (به کارشناس نشان داده می‌شود)</span>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button type="button" className="btn-danger-link" disabled={act.busy || reason.trim().length < 3} onClick={() => void post("reject", { reason: reason.trim() })}>رد</button>
        </Card>
      ) : d.reason && <Card title="دلیل" icon="alert"><p className="user-text">{d.reason}</p></Card>}
    {dialog}
    </main>
  );
}
