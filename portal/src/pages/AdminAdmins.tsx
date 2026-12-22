import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button, Checkbox, Input } from "glisse";
import { api, faDate } from "../api";
import { usePermissions, useSession } from "../session";
import { ErrorNote, Icon, useAction, useConfirm, PSelect } from "../components/ui";
import { STAFF_ROLE } from "../fa";

interface StaffRow { userId: string; name: string; roles: string[] }

/** Staff roles (policy engine): only the MD sees this. The server refuses what the rules forbid and says why. */
function RolesCard({ meId }: { meId?: string }) {
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [who, setWho] = useState("");
  const [roles, setRoles] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [saved, setSaved] = useState(false);
  const act = useAction();
  const load = useCallback(() => api<StaffRow[]>("/api/admin/staff").then(setStaff).catch(act.setError), []);
  useEffect(() => { void load(); }, [load]);
  const pick = (id: string) => { setWho(id); setRoles(staff.find((s) => s.userId === id)?.roles ?? []); setSaved(false); };
  const toggle = (r: string) => setRoles((rs) => (rs.includes(r) ? rs.filter((x) => x !== r) : [...rs, r].sort()));
  async function save(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    await act.run(async () => {
      await api(`/api/admin/staff/${who}/roles`, { method: "PUT", json: { roles, reason } });
      setReason(""); setSaved(true); await load();
    });
  }
  return (
    <form onSubmit={save} className="card form-card">
      <h2><Icon name="shield" />نقش‌ها</h2>
      <ErrorNote error={act.error} />
      {saved && <div className="note ok" role="status">نقش‌ها ذخیره شد.</div>}
      <label className="field"><span>نفر</span>
        <PSelect size="lg" required value={who} onValueChange={(v) => pick(v)}>
          <option value="">انتخاب کن</option>
          {staff.map((s) => <option key={s.userId} value={s.userId} disabled={s.userId === meId}>{s.name}{s.userId === meId ? " (خودت)" : ""}</option>)}
        </PSelect></label>
      <fieldset className="chips" disabled={!who}>
        <legend>نقش‌ها</legend>
        {Object.entries(STAFF_ROLE).map(([id, label]) => <label key={id} className="chip">
          <Checkbox checked={roles.includes(id)} onCheckedChange={() => toggle(id)} />{label}</label>)}
      </fieldset>
      <label className="field"><span>دلیل</span>
        <Input size="lg" type="text" required value={reason} onValueChange={(v) => setReason(v)} /></label>
      <Button type="submit" variant="filled" disabled={act.busy || !who}>ذخیره</Button>
    </form>
  );
}

interface AdminRow { id: string; name: string; email: string; twoFactorEnabled: boolean; banned: boolean | null; createdAt: string }

export function AdminAdmins() {
  const { me } = useSession();
  const { can } = usePermissions();
  const [rows, setRows] = useState<AdminRow[]>([]);
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const [f, setF] = useState({ name: "", email: "", password: "" });
  const load = useCallback(() => api<AdminRow[]>("/api/admin/admins").then(setRows).catch(act.setError), []);
  useEffect(() => { void load(); }, [load]);
  async function add(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => { await api("/api/admin/admins", { method: "POST", json: f }); setF({ name: "", email: "", password: "" }); await load(); });
  }
  return (
    <main className="wide">
      <h1>مدیرها</h1>
      <ErrorNote error={act.error} />
      <div className="card table-wrap"><table className="cards-on-phone pv-table">
        <thead><tr><th>نام</th><th>ایمیل</th><th>TOTP</th><th>وضعیت</th><th>ساخت</th><th></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}>
          <td data-label="نام" className="user-text">{r.name}{r.id === me?.id && " (خودت)"}</td><td data-label="ایمیل" className="mono">{r.email}</td>
          <td data-label="TOTP">{r.twoFactorEnabled ? "فعال" : "فعال نشده"}</td><td data-label="وضعیت">{r.banned ? "غیرفعال" : "فعال"}</td><td data-label="ساخت">{faDate(r.createdAt)}</td>
          <td data-label="">{!r.banned && <Button destructive disabled={act.busy} onClick={async () => {
 if (await confirm({ title: `دسترسی مدیر «${r.name}» برداشته و حسابش غیرفعال شود؟`, confirmLabel: "برداشتن دسترسی", destructive: true })) void act.run(async () => { await api(`/api/admin/admins/${r.id}`, { method: "DELETE" }); await load(); });
 }}>برداشتن دسترسی</Button>}</td>
        </tr>)}</tbody>
      </table></div>
      <form onSubmit={add} className="card form-card">
        <h2><Icon name="user" />افزودن مدیر</h2>
        <p className="muted small">مدیر جدید با این رمز وارد می‌شود و باید اول ورود دومرحله‌ای را فعال کند. رمز را از راه امن به او بده.</p>
        <div className="grid2">
          <label className="field"><span>نام</span><Input size="lg" type="text" required value={f.name} onValueChange={(v) => setF({ ...f, name: v })} /></label>
          <label className="field"><span>ایمیل</span><Input size="lg" type="email" dir="ltr" required value={f.email} onValueChange={(v) => setF({ ...f, email: v })} /></label>
        </div>
        <label className="field"><span>رمز اولیه (حداقل ۱۲ حرف)</span>
          <Input size="lg" type="password" dir="ltr" autoComplete="new-password" required minLength={12} value={f.password} onValueChange={(v) => setF({ ...f, password: v })} /></label>
        <Button type="submit" variant="filled" disabled={act.busy}>افزودن</Button>
      </form>
      {can("staff.grant_role") && <RolesCard meId={me?.id} />}
    {dialog}
    </main>
  );
}
