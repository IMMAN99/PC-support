import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, faDate } from "../api";
import { usePermissions, useSession } from "../session";
import { ErrorNote, Icon, useAction, useConfirm } from "../components/ui";
import { STAFF_ROLE } from "../fa";
import { DeskNumber, RecoverCode } from "../components/RecoverCode";
import { EnterAccount } from "../components/Inside";

interface StaffRow { userId: string; name: string; roles: string[]; isOwner?: boolean }

/** Staff roles (policy engine): only an admin sees this, and only an owner changes the admin role. The server refuses what the rules forbid and says why. */
function RolesCard({ meId, owner }: { meId?: string; owner: boolean }) {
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
        <select required value={who} onChange={(e) => pick(e.target.value)}>
          <option value="">انتخاب کن</option>
          {staff.map((s) => <option key={s.userId} value={s.userId} disabled={s.userId === meId || s.isOwner}>{s.name}{s.userId === meId ? " (خودت)" : s.isOwner ? " (مالک)" : ""}</option>)}
        </select></label>
      <fieldset className="chips" disabled={!who}>
        <legend>نقش‌ها</legend>
        {Object.entries(STAFF_ROLE).map(([id, label]) => <label key={id} className="chip">
          <input type="checkbox" checked={roles.includes(id)} disabled={id === "md" && !owner} onChange={() => toggle(id)} />{label}</label>)}
      </fieldset>
      <label className="field"><span>دلیل</span>
        <input type="text" required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button className="btn-primary" disabled={act.busy || !who}>ذخیره</button>
    </form>
  );
}

interface AdminRow { id: string; name: string; email: string; twoFactorEnabled: boolean; banned: boolean | null; createdAt: string; phoneConfirmed: boolean; isOwner?: boolean; isAdmin?: boolean }

export function AdminAdmins() {
  const { me } = useSession();
  const { can } = usePermissions();
  const [rows, setRows] = useState<AdminRow[]>([]);
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const [f, setF] = useState({ name: "", email: "" });
  const [sentTo, setSentTo] = useState("");
  const load = useCallback(() => api<AdminRow[]>("/api/admin/admins").then(setRows).catch(act.setError), []);
  useEffect(() => { void load(); }, [load]);
  async function add(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => { await api("/api/admin/admins", { method: "POST", json: f }); setF({ name: "", email: "" }); setSentTo(f.email); await load(); });
  }
  const atDesk = rows.filter((r) => !r.banned && !r.isOwner && r.id !== me?.id && (!r.isAdmin || me?.isOwner)).map((r) => ({ id: r.id, name: r.name }));
  return (
    <main className="wide">
      <h1>مدیرها</h1>
      <ErrorNote error={act.error} />
      <div className="card table-wrap"><table className="cards-on-phone pv-table">
        <thead><tr><th>نام</th><th>ایمیل</th><th>TOTP</th><th>موبایل</th><th>وضعیت</th><th>ساخت</th><th></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}>
          <td data-label="نام" className="user-text">{r.name}{r.isOwner ? " (مالک)" : r.isAdmin ? " (مدیر کل)" : ""}{r.id === me?.id && " (خودت)"}{!r.banned && !r.isOwner && <> <EnterAccount id={r.id} name={r.name} /></>}</td><td data-label="ایمیل" className="mono">{r.email}</td>
          <td data-label="TOTP">{r.twoFactorEnabled ? "فعال" : "فعال نشده"}</td><td data-label="موبایل">{r.phoneConfirmed ? "تأیید شده" : <span title="تا شماره‌اش را تأیید نکند بخش‌های کاری برایش بسته است">شماره تأیید نشده</span>}</td><td data-label="وضعیت">{r.banned ? "غیرفعال" : "فعال"}</td><td data-label="ساخت">{faDate(r.createdAt)}</td>
          <td data-label="">{!r.banned && !r.isOwner && (!r.isAdmin || me?.isOwner) && <button type="button" className="btn-danger-link" disabled={act.busy} onClick={async () => {
            if (await confirm({ title: `دسترسی مدیر «${r.name}» برداشته و حسابش غیرفعال شود؟`, confirmLabel: "برداشتن دسترسی", destructive: true })) void act.run(async () => { await api(`/api/admin/admins/${r.id}`, { method: "DELETE" }); await load(); });
          }}>برداشتن دسترسی</button>}</td>
        </tr>)}</tbody>
      </table></div>
      <form onSubmit={add} className="card form-card">
        <h2><Icon name="user" />افزودن مدیر</h2>
        <p className="muted small">پیوند گذاشتن رمز به ایمیل مدیر جدید می‌رود؛ بعد از ورود باید اول ورود دومرحله‌ای را فعال کند. تا وقتی به او نقش ندهی، به هیچ بخشی دسترسی ندارد.</p>
        <div className="grid2">
          <label className="field"><span>نام</span><input type="text" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>ایمیل</span><input type="email" dir="ltr" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
        </div>
        {sentTo && <div className="note ok" role="status">مدیر اضافه شد. پیوند گذاشتن رمز به {sentTo} فرستاده شد و یک ساعت اعتبار دارد؛ بعد از آن با «رمزم را فراموش کرده‌ام» و کد ایمیلی رمز می‌گذارد.</div>}
        <button className="btn-primary" disabled={act.busy}>افزودن</button>
      </form>
      {can("accounts.recover") && <><RecoverCode people={atDesk} /><DeskNumber people={atDesk} onDone={() => void load()} /></>}
      {can("staff.grant_role") && <RolesCard meId={me?.id} owner={!!me?.isOwner} />}
    {dialog}
    </main>
  );
}
