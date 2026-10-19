import { useEffect, useState } from "react";
import { api, faDate } from "../api";
import { ErrorNote } from "../components/ui";

interface Row { id: string; action: string; actorId: string | null; target: string | null; details: unknown; ip: string | null; createdAt: string }

export function AdminAudit() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<Row[]>("/api/admin/audit").then(setRows).catch(setError); }, []);
  return (
    <main>
      <h1>گزارش فعالیت</h1>
      <p className="muted">۱۰۰ رویداد آخر. این گزارش قابل ویرایش یا حذف نیست.</p>
      <ErrorNote error={error} />
      {rows && <div className="card table-wrap"><table>
        <thead><tr><th>زمان</th><th>رویداد</th><th>انجام‌دهنده</th><th>هدف</th><th>جزئیات</th><th>IP</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}>
          <td>{faDate(r.createdAt)}</td><td className="mono">{r.action}</td><td className="mono small">{r.actorId?.slice(0, 8) ?? "سیستم"}</td>
          <td className="mono small">{r.target?.slice(0, 8) ?? "—"}</td><td className="mono small">{JSON.stringify(r.details)}</td><td className="mono small">{r.ip ?? ""}</td>
        </tr>)}</tbody>
      </table></div>}
    </main>
  );
}
