import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, faDate } from "../api";
import { useSession } from "../session";
import { ErrorNote, useAction } from "../components/ui";

interface AdminRow { id: string; name: string; email: string; twoFactorEnabled: boolean; banned: boolean | null; createdAt: string }

export function AdminAdmins() {
  const { me } = useSession();
  const [rows, setRows] = useState<AdminRow[]>([]);
  const act = useAction();
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const load = useCallback(() => api<AdminRow[]>("/api/admin/admins").then(setRows).catch(act.setError), []);
  useEffect(() => { void load(); }, [load]);
  async function add(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => { await api("/api/admin/admins", { method: "POST", json: f }); setF({ name: "", email: "", password: "" }); await load(); });
  }
  return (
    <main>
      <h1>مدیرها</h1>
      <ErrorNote error={act.error} />
      <div className="card table-wrap"><table>
        <thead><tr><th>نام</th><th>ایمیل</th><th>TOTP</th><th>وضعیت</th><th>ساخت</th><th></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}>
          <td>{r.name}{r.id === me?.id && " (خودت)"}</td><td className="mono">{r.email}</td>
          <td>{r.twoFactorEnabled ? "فعال" : "فعال نشده"}</td><td>{r.banned ? "غیرفعال" : "فعال"}</td><td>{faDate(r.createdAt)}</td>
          <td>{!r.banned && <button type="button" className="btn-danger" disabled={act.busy} onClick={() => {
            if (confirm(`دسترسی مدیر «${r.name}» برداشته و حسابش غیرفعال شود؟`)) void act.run(async () => { await api(`/api/admin/admins/${r.id}`, { method: "DELETE" }); await load(); });
          }}>برداشتن دسترسی</button>}</td>
        </tr>)}</tbody>
      </table></div>
      <form onSubmit={add} className="card">
        <h2>افزودن مدیر</h2>
        <p className="muted small">مدیر جدید با این رمز وارد می‌شود و باید اول ورود دومرحله‌ای را فعال کند. رمز را از راه امن به او بده.</p>
        <div className="grid2">
          <label className="field"><span>نام</span><input type="text" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>ایمیل</span><input type="email" dir="ltr" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        </div>
        <label className="field"><span>رمز اولیه (حداقل ۱۲ حرف)</span>
          <input type="password" dir="ltr" autoComplete="new-password" required minLength={12} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
        <button className="btn-primary" disabled={act.busy}>افزودن</button>
      </form>
    </main>
  );
}
