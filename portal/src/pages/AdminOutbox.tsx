import { useEffect, useState } from "react";
import { api, ApiError, faDate } from "../api";
import { ErrorNote, linkIn } from "../components/ui";

interface Msg { id: string; channel: string; recipient: string; subject: string; body: string; createdAt: string }

export function AdminOutbox() {
  const [rows, setRows] = useState<Msg[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => { api<Msg[]>("/api/dev/outbox").then(setRows).catch(setError); }, []);
  if (error instanceof ApiError && error.status === 404) return <main><h1>پیام‌های آزمایشی</h1><p className="muted">این بخش فقط در حالت توسعه وجود دارد.</p></main>;
  return (
    <main className="wide">
      <h1>پیام‌های آزمایشی</h1>
      <div className="note dev">در این نسخه هیچ پیامک یا ایمیلی فرستاده نمی‌شود. پیام‌هایی که باید فرستاده می‌شدند اینجا نگه داشته می‌شوند.</div>
      <ErrorNote error={error} />
      {rows && <div className="card table-wrap"><table className="cards-on-phone pv-table">
        <thead><tr><th>زمان</th><th>نوع</th><th>گیرنده</th><th>موضوع</th><th>متن</th></tr></thead>
        <tbody>{rows.map((m) => <tr key={m.id}>
          <td data-label="زمان">{faDate(m.createdAt)}</td><td data-label="نوع">{m.channel === "sms" ? "پیامک" : "ایمیل"}</td><td data-label="گیرنده" className="mono">{m.recipient}</td><td data-label="موضوع">{m.subject}</td>
          <td data-label="متن">{linkIn(m.body) ? <a href={linkIn(m.body)} className="mono small">{linkIn(m.body)!.slice(0, 60)}…</a> : <span className="mono">{m.body}</span>}</td>
        </tr>)}</tbody>
      </table></div>}
    </main>
  );
}
