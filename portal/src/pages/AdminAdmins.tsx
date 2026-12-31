import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, faDate, latinDigits } from "../api";
import { itemLabel } from "../fa";
import { usePermissions, useSession } from "../session";
import { ErrorNote, Icon, useAction, useConfirm } from "../components/ui";
import { JobsCard } from "../components/JobsCard";
import { DeskNumber, RecoverCode } from "../components/RecoverCode";
import { EnterAccount } from "../components/Inside";

interface AdminRow { id: string; name: string; email: string; twoFactorEnabled: boolean; banned: boolean | null; createdAt: string; phoneConfirmed: boolean; isOwner?: boolean; isAdmin?: boolean }

export function AdminAdmins() {
  const { me } = useSession();
  const { can } = usePermissions();
  const [rows, setRows] = useState<AdminRow[]>([]);
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const adding = useAction();
  const [f, setF] = useState({ name: "", who: "" });
  const [done, setDone] = useState<{ name: string; existing: boolean; who: string } | null>(null);
  const [added, setAdded] = useState(0);   // the access card asks for the list again after somebody new
  const [former, setFormer] = useState<{ id: string; name: string }[]>([]);   // left the office with work money open: they sign in like a worker, so the desk helps them too
  useEffect(() => { if (can("accounts.recover")) api<{ technicianId: string; name: string | null; former: boolean }[]>("/api/admin/wallets").then((w) => setFormer(w.filter((x) => x.former).map((x) => ({ id: x.technicianId, name: x.name ?? "" })))).catch(() => {}); }, [added, can("accounts.recover")]);
  const load = useCallback(() => api<AdminRow[]>("/api/admin/admins").then(setRows).catch(act.setError), []);
  useEffect(() => { void load(); }, [load]);
  async function add(e: FormEvent) {
    e.preventDefault();
    const who = f.who.trim(), name = f.name.trim(), json = who.includes("@") ? { email: who, ...(name ? { name } : {}) } : { phone: latinDigits(who) };
    setDone(null);
    await adding.run(async () => { setDone({ ...await api<{ name: string; existing: boolean }>("/api/admin/admins", { method: "POST", json }), who }); setF({ name: "", who: "" }); setAdded((n) => n + 1); await load(); });
  }
  const missing = adding.error instanceof ApiError && adding.error.code === "ACCOUNT_INCOMPLETE" ? (adding.error.body as { missing?: string[] }).missing ?? [] : [];
  const atDesk = rows.filter((r) => !r.banned && !r.isOwner && r.id !== me?.id && (!r.isAdmin || me?.isOwner)).map((r) => ({ id: r.id, name: r.name })).concat(former);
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
            if (await confirm({ title: `دسترسی «${r.name}» برداشته شود؟`, message: `دسترسی کاری‌اش بسته می‌شود و درخواست‌های در دستش به صف برمی‌گردد. ${r.phoneConfirmed ? "حساب مشتری، درخواست‌ها و اعتبارش می‌ماند. اگر در کیف پول کاری‌اش پولی هست، هنوز می‌تواند آن را برداشت کند." : "شمارهٔ تأییدشده ندارد، پس حسابش هم بسته می‌شود."}`, confirmLabel: "برداشتن دسترسی", destructive: true })) void act.run(async () => { await api(`/api/admin/admins/${r.id}`, { method: "DELETE" }); setDone(null); setAdded((n) => n + 1); await load(); });
          }}>برداشتن دسترسی</button>}</td>
        </tr>)}</tbody>
      </table></div>
      <form onSubmit={add} className="card form-card">
        <h2><Icon name="user" />افزودن مدیر</h2>
        <p className="muted small">اگر این شخص حساب مشتری دارد، همان حساب حساب کاری‌اش می‌شود. اگر ندارد، ایمیل و نامش را بنویس تا پیوند گذاشتن رمز برایش برود. تا وقتی در «دسترسی‌ها» کاری به او ندهی، به هیچ بخشی دسترسی ندارد.</p>
        <div className="grid2">
          <label className="field"><span>ایمیل یا موبایل</span><input type="text" dir="ltr" autoComplete="off" required maxLength={254} value={f.who} onChange={(e) => setF({ ...f, who: e.target.value })} /></label>
          <label className="field"><span>نام (فقط اگر حساب ندارد)</span><input type="text" maxLength={100} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        </div>
        <ErrorNote error={adding.error} texts={missing.length ? { ACCOUNT_INCOMPLETE: `این حساب کامل نیست. اول خودش در «اطلاعات من» این‌ها را اضافه کند: ${missing.map(itemLabel).join("، ")}` } : undefined} />
        {done?.existing && <div className="note ok" role="status">{done.name} حالا همکار است؛ همان حساب، با درخواست‌ها و اعتبارش. از همهٔ دستگاه‌ها خارج شد و از این به بعد با رمز و مرحلهٔ دوم وارد می‌شود. در «دسترسی‌ها» کارهایش را مشخص کن.</div>}
        {done && !done.existing && <div className="note ok" role="status">مدیر اضافه شد. پیوند گذاشتن رمز به {done.who} فرستاده شد و یک ساعت اعتبار دارد؛ بعد از آن با «رمزم را فراموش کرده‌ام» و کد ایمیلی رمز می‌گذارد.</div>}
        <button className="btn-primary" disabled={adding.busy}>افزودن</button>
      </form>
      {can("accounts.recover") && <><RecoverCode people={atDesk} /><DeskNumber people={atDesk} onDone={() => void load()} /></>}
      {can("staff.grant_role") && <JobsCard key={added} meId={me?.id} owner={!!me?.isOwner} />}
    {dialog}
    </main>
  );
}
