import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, faDate } from "../api";
import { CUSTOMER_STATUS, REQUEST_TYPE } from "../fa";
import { ErrorNote } from "../components/ui";

interface Row { code: string; type: string; status: string; category: string; createdAt: string }

/** Customer panel home: every request linked to this account, newest first. */
export function CustomerHome() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<Row[]>("/api/customer/requests").then(setRows).catch(setError); }, []);
  return (
    <main>
      <div className="spread">
        <h1>درخواست‌ها</h1>
        <Link to="/customer/new" className="btn btn-primary">درخواست جدید</Link>
      </div>
      <ErrorNote error={error} />
      {rows && (rows.length === 0 ? <p className="muted">موردی نیست.</p> : (
        <div className="card table-wrap"><table className="cards-on-phone">
          <thead><tr><th>کد</th><th>نوع</th><th>موضوع</th><th>وضعیت</th><th>ثبت</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.code}>
            <td data-label="کد"><Link to={`/customer/requests/${r.code}`} className="mono">{r.code}</Link></td>
            <td data-label="نوع">{REQUEST_TYPE[r.type]}</td><td data-label="موضوع">{r.category}</td>
            <td data-label="وضعیت">{CUSTOMER_STATUS[r.status]}</td><td data-label="ثبت">{faDate(r.createdAt)}</td>
          </tr>)}</tbody>
        </table></div>
      ))}
    </main>
  );
}
