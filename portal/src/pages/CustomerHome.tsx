import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, faDate } from "../api";
import { CUSTOMER_STATUS, REQUEST_TYPE } from "../fa";
import { EmptyState, ErrorNote, StatusBadge } from "../components/ui";
import { Highlight } from "../search/Highlight";
import { useLocalSearch } from "../search/useLocalSearch";

interface Row { code: string; type: string; status: string; category: string; createdAt: string }

/** Customer panel home: every request linked to this account, newest first. */
export function CustomerHome() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<Row[]>("/api/customer/requests").then(setRows).catch(setError); }, []);
  const { box, filtered, words } = useLocalSearch(rows, (r) => [r.code, REQUEST_TYPE[r.type], r.category, CUSTOMER_STATUS[r.status], faDate(r.createdAt)].join(" "));
  return (
    <main>
      <div className="spread">
        <h1>درخواست‌ها</h1>
        <Link to="/customer/new" className="btn btn-primary">درخواست جدید</Link>
      </div>
      <ErrorNote error={error} />
      {rows && rows.length > 0 && box}
      {rows && (rows.length === 0 ? <EmptyState icon="inbox" title="موردی نیست."><Link to="/customer/new" className="btn btn-primary">درخواست جدید</Link></EmptyState> : filtered.length > 0 && (
        <div className="card table-wrap"><table className="cards-on-phone">
          <thead><tr><th>کد</th><th>نوع</th><th>موضوع</th><th>وضعیت</th><th>ثبت</th></tr></thead>
          <tbody>{filtered.map((r) => <tr key={r.code}>
            <td data-label="کد"><Link to={`/customer/requests/${r.code}`} className="mono"><Highlight text={r.code} words={words} /></Link></td>
            <td data-label="نوع"><Highlight text={REQUEST_TYPE[r.type] ?? ""} words={words} /></td><td data-label="موضوع"><Highlight text={r.category} words={words} /></td>
            <td data-label="وضعیت"><StatusBadge domain="customer" status={r.status} label={<Highlight text={CUSTOMER_STATUS[r.status] ?? ""} words={words} />} /></td><td data-label="ثبت"><Highlight text={faDate(r.createdAt)} words={words} /></td>
          </tr>)}</tbody>
        </table></div>
      ))}
    </main>
  );
}
