import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { ApiError, api } from "../api";
import { useSession } from "../session";
import { CONTACT, OS_CHOICES, REQUEST_TOOL } from "../fa";
import { Card, ErrorNote, Icon, useAction, useConfirm } from "../components/ui";

export interface Device { id: string; label: string; os: string | null; tool: string; remoteId: string | null }
export interface Profile { name: string; phone: string; contactMethod: string | null; address: string | null; devices: Device[] }

const EMPTY_DEVICE = { label: "", os: "", tool: "anydesk", remoteId: "" };

/** Name, contact method, address; devices (add, edit, delete); deleting the account (spec §7). */
export function CustomerInfo() {
  const { me, refresh } = useSession();
  const navigate = useNavigate();
  const [p, setP] = useState<Profile | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [form, setForm] = useState({ name: "", contactMethod: "", address: "" });
  const [saved, setSaved] = useState(false);
  const [username, setUsername] = useState(me?.displayUsername ?? "");
  const [usernameSaved, setUsernameSaved] = useState(false);
  const [devices, setDevices] = useState<Device[]>([]);
  const [dev, setDev] = useState(EMPTY_DEVICE);
  const [editing, setEditing] = useState<string | null>(null);
  const profileAct = useAction();
  const deviceAct = useAction();
  const deleteAct = useAction();
  const { confirm, dialog } = useConfirm();
  const usernameAct = useAction();
  useEffect(() => {
    api<Profile>("/api/customer/me").then((x) => {
      setP(x); setDevices(x.devices);
      setForm({ name: x.name, contactMethod: x.contactMethod ?? "", address: x.address ?? "" });
    }).catch(setLoadError);
  }, []);

  if (loadError) return <main><ErrorNote error={loadError} /></main>;
  if (!p) return <main><p className="muted">در حال بارگذاری…</p></main>;

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    await profileAct.run(async () => {
      await api("/api/customer/me", { method: "PATCH", json: { name: form.name.trim(), contactMethod: form.contactMethod || undefined, address: form.address.trim() } });
      setSaved(true);
    });
  }
  async function saveUsername(e: FormEvent) {
    e.preventDefault();
    setUsernameSaved(false);
    await usernameAct.run(async () => {
      await api("/api/auth/update-user", { method: "POST", json: { username: username.trim() } });
      await refresh();
      setUsernameSaved(true);
    });
  }
  async function saveDevice(e: FormEvent) {
    e.preventDefault();
    const json = { label: dev.label.trim(), os: dev.os.trim(), tool: dev.tool, remoteId: dev.remoteId.trim() };
    await deviceAct.run(async () => {
      const d = await api<Device>(editing ? `/api/customer/devices/${editing}` : "/api/customer/devices", { method: editing ? "PATCH" : "POST", json });
      setDevices((list) => editing ? list.map((x) => (x.id === d.id ? d : x)) : [...list, d]);
      setDev(EMPTY_DEVICE); setEditing(null);
    });
  }
  const removeDevice = async (x: Device) => {
    if (!await confirm({ title: "این دستگاه حذف شود؟", message: `«${x.label}» از دستگاه‌های ذخیره‌شده‌ات پاک می‌شود.`, confirmLabel: "حذف دستگاه", destructive: true })) return;
    await deviceAct.run(async () => {
      await api(`/api/customer/devices/${x.id}`, { method: "DELETE" });
      setDevices((list) => list.filter((d) => d.id !== x.id));
      if (editing === x.id) { setDev(EMPTY_DEVICE); setEditing(null); }
    });
  };
  const deleteAccount = async () => {
    if (!await confirm({ title: "حسابت پاک شود؟", message: "حسابت و دستگاه‌هایت پاک می‌شوند. درخواست‌ها طبق قانون نگهداری ۱۲ ماهه پاک می‌شوند.", confirmLabel: "پاک کردن حساب", destructive: true })) return;
    void deleteAct.run(async () => {
      try {
        await api("/api/customer/me", { method: "DELETE" });
      } catch (e) {
        // money design (owner option a): credit left is lost only after the customer says so
        if (!(e instanceof ApiError) || (e.code !== "CASHABLE_CREDIT" && e.code !== "CREDIT_LEFT")) throw e;
        const message = e.code === "CASHABLE_CREDIT"
          ? "هنوز اعتبار قابل برداشت داری. اگر حساب را پاک کنی، آن اعتبار و بقیهٔ اعتبارت از بین می‌رود. بهتر است اول از «اعتبار من» برداشت کنی."
          : "هنوز اعتبار داری. اگر حساب را پاک کنی، این اعتبار از بین می‌رود و برنمی‌گردد.";
        if (!await confirm({ title: "اعتبارت از بین می‌رود", message, confirmLabel: "پاک کن و اعتبار را از دست بده", destructive: true })) return;
        await api("/api/customer/me", { method: "DELETE", json: { forfeit: true } });
      }
      await refresh();   // the server removed the session with the account
      navigate("/customer/signin", { replace: true });
    });
  };

  return (
    <main className="read">
      <h1>اطلاعات من</h1>
      <form className="card" onSubmit={saveProfile}>
        <h2><Icon name="user" />مشخصات من</h2>
        <p className="small">شمارهٔ موبایل: <span className="mono">{p.phone}</span></p>
        <label className="field"><span>نام و نام خانوادگی</span>
          <input type="text" required minLength={2} maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label className="field"><span>روش تماس دلخواه</span>
          <select value={form.contactMethod} onChange={(e) => setForm({ ...form, contactMethod: e.target.value })}>
            {!p.contactMethod && <option value="">—</option>}
            {Object.entries(CONTACT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="field"><span>نشانی</span>
          <textarea maxLength={300} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></label>
        <ErrorNote error={profileAct.error} />
        {saved && <div className="note ok" role="status">ذخیره شد.</div>}
        <button className="btn-primary" disabled={profileAct.busy}>ذخیره</button>
      </form>

      <form className="card" onSubmit={saveUsername}>
        <h2><Icon name="shield" />ورود به حساب</h2>
        <label className="field"><span>نام کاربری</span>
          <input type="text" dir="ltr" required minLength={3} maxLength={30} value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <ErrorNote error={usernameAct.error} />
        {usernameSaved && <div className="note ok" role="status">ذخیره شد.</div>}
        <button className="btn-primary" disabled={usernameAct.busy}>ذخیرهٔ نام کاربری</button>
      </form>

      <Card title="دستگاه‌ها" icon="phone">
        {devices.length > 0 && <div className="table-wrap"><table className="cards-on-phone">
          <thead><tr><th>نام دستگاه</th><th>سیستم‌عامل</th><th>برنامهٔ اتصال</th><th>شناسهٔ اتصال</th><th></th></tr></thead>
          <tbody>{devices.map((x) => <tr key={x.id}>
            <td data-label="نام دستگاه">{x.label}</td><td data-label="سیستم‌عامل">{x.os ?? "—"}</td>
            <td data-label="برنامهٔ اتصال">{REQUEST_TOOL[x.tool] ?? x.tool}</td><td data-label="شناسهٔ اتصال"><span className="mono">{x.remoteId ?? "—"}</span></td>
            <td data-label=""><div className="row">
              <button type="button" className="btn-ghost" disabled={deviceAct.busy}
                onClick={() => { setEditing(x.id); setDev({ label: x.label, os: x.os ?? "", tool: x.tool, remoteId: x.remoteId ?? "" }); }}>ویرایش</button>
              <button type="button" className="btn-danger-link" disabled={deviceAct.busy} onClick={() => void removeDevice(x)}>حذف</button>
            </div></td>
          </tr>)}</tbody>
        </table></div>}
        <form onSubmit={saveDevice}>
          <div className="grid2">
            <label className="field"><span>نام دستگاه</span>
              <input type="text" required maxLength={60} placeholder="مثلاً لپ‌تاپ کار" value={dev.label} onChange={(e) => setDev({ ...dev, label: e.target.value })} /></label>
            <label className="field"><span>سیستم‌عامل</span>
              <input type="text" list="device-os" maxLength={60} value={dev.os} onChange={(e) => setDev({ ...dev, os: e.target.value })} /></label>
            <label className="field"><span>برنامهٔ اتصال</span>
              <select value={dev.tool} onChange={(e) => setDev({ ...dev, tool: e.target.value })}>
                {Object.entries(REQUEST_TOOL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label className="field"><span>شناسهٔ اتصال</span>
              <input type="text" dir="ltr" maxLength={40} value={dev.remoteId} onChange={(e) => setDev({ ...dev, remoteId: e.target.value })} /></label>
          </div>
          <datalist id="device-os">{OS_CHOICES.map((o) => <option key={o} value={o} />)}</datalist>
          <ErrorNote error={deviceAct.error} />
          <div className="row">
            <button className="btn-primary" disabled={deviceAct.busy}>{editing ? "ذخیره" : "افزودن دستگاه"}</button>
            {editing && <button type="button" className="btn-ghost" onClick={() => { setDev(EMPTY_DEVICE); setEditing(null); }}>انصراف</button>}
          </div>
        </form>
      </Card>

      <section className="card danger-zone">
        <h2><Icon name="alert" />حذف حساب</h2>
        <p className="small">حسابت و دستگاه‌هایت پاک می‌شوند و این کار برگشت ندارد.</p>
        <ErrorNote error={deleteAct.error} />
        <button type="button" className="btn-danger-link" disabled={deleteAct.busy} onClick={() => void deleteAccount()}>حذف حساب</button>
      </section>
    {dialog}
    </main>
  );
}
