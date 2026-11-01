import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, faDate } from "../api";
import { REQUEST_STATUS, REQUEST_TYPE, SAMPLE_LABEL } from "../fa";
import { ErrorNote } from "../components/ui";

interface Row { id: string; code: string; type: string; status: string; category: string; customerName: string | null; createdAt: string;
  isSample: boolean; unclaimedAlert: boolean; assignee: { name: string } | null }

export function AdminRequests() {
  const [status, setStatus] = useState("");
  const [type, setType] = useState("");
  const [typed, setTyped] = useState("");
  const [username, setUsername] = useState(""); // the applied filter (Q-T1: find a customer's requests by username)
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    const qs = new URLSearchParams({ ...(status && { status }), ...(type && { type }), ...(username && { customerUsername: username }) }).toString();
    api<Row[]>(`/api/admin/requests${qs ? `?${qs}` : ""}`).then(setRows).catch(setError);
  }, [status, type, username]);
  const alerts = rows?.filter((r) => r.unclaimedAlert).length ?? 0;
  return (
    <main>
      <h1>درخواست‌های مشتری</h1>
      {alerts > 0 && <div className="note bad" role="status">{alerts} درخواست بیش از ۱۵ دقیقه در صف مانده است.</div>}
      <div className="row">
        <label className="field"><span>وضعیت</span><select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">همه</option>{Object.entries(REQUEST_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field"><span>نوع</span><select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">همه</option>{Object.entries(REQUEST_TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      </div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); setUsername(typed.trim()); }}>
        <label className="field"><span>نام کاربری مشتری</span><input type="text" dir="ltr" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
        <button type="submit" className="btn-primary">جستجو</button>
        {username && <button type="button" onClick={() => { setTyped(""); setUsername(""); }}>پاک کردن</button>}
      </form>
      <ErrorNote error={error} />
      {rows && (rows.length === 0 ? <p className="muted">موردی نیست.</p> : (
        <div className="card table-wrap"><table className="cards-on-phone">
          <thead><tr><th>کد</th><th>نوع</th><th>موضوع</th><th>مشتری</th><th>وضعیت</th><th>کارشناس</th><th>ثبت</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}>
            <td data-label="کد"><Link to={`/admin/requests/${r.id}`} className="mono">{r.code}</Link>{r.isSample && <div><span className="badge warn">{SAMPLE_LABEL}</span></div>}</td>
            <td data-label="نوع">{REQUEST_TYPE[r.type]}</td><td data-label="موضوع">{r.category}</td><td data-label="مشتری">{r.customerName ?? "—"}</td>
            <td data-label="وضعیت">{REQUEST_STATUS[r.status]}{r.unclaimedAlert && <div><span className="badge bad">بیش از ۱۵ دقیقه</span></div>}</td>
            <td data-label="کارشناس">{r.assignee?.name ?? "—"}</td><td data-label="ثبت">{faDate(r.createdAt)}</td>
          </tr>)}</tbody>
        </table></div>
      ))}
    </main>
  );
}
