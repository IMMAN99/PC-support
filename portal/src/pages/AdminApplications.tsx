import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, faDate } from "../api";
import { STATUS } from "../fa";
import { ErrorNote } from "../components/ui";

interface Row { id: string; status: string; submittedAt: string | null; createdAt: string; user?: { name: string; email: string; isSenior: boolean } }

export function AdminApplications() {
  const [status, setStatus] = useState("submitted");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    setRows(null);
    api<Row[]>(`/api/admin/applications${status ? `?status=${status}` : ""}`).then(setRows).catch(setError);
  }, [status]);
  return (
    <main>
      <h1>درخواست‌های همکاری</h1>
      <label className="field" style={{ maxWidth: 320 }}><span>وضعیت</span>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">همه</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
      <ErrorNote error={error} />
      {rows && (rows.length === 0 ? <p className="muted">موردی نیست.</p> : (
        <div className="card table-wrap"><table>
          <thead><tr><th>نام</th><th>ایمیل</th><th>وضعیت</th><th>ارسال</th><th></th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}>
            <td>{r.user?.name}{r.user?.isSenior && <span className="badge ok"> ارشد</span>}</td>
            <td className="mono">{r.user?.email}</td>
            <td>{STATUS[r.status]}</td>
            <td>{faDate(r.submittedAt)}</td>
            <td><Link to={`/admin/applications/${r.id}`}>بررسی</Link></td>
          </tr>)}</tbody>
        </table></div>
      ))}
    </main>
  );
}
