import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, ApiError, faDigits } from "../api";
import { CR_STATUS, CR_SUBJECT, SKILLS, TOOLS } from "../fa";
import { myJobs } from "../jobs";
import { usePermissions, useSession } from "../session";
import { FreshError as AccountError } from "../components/FreshError";
import { MobileSection, Security } from "../components/Security";
import { Card, ErrorNote, useAction, StatusBadge } from "../components/ui";

/** «اطلاعات من» for technicians and admins (spec §4): name read-only; username, email, mobile and password by the owner. */
export function Account() {
  const { me } = useSession();
  const { admin, jobs } = usePermissions();
  const [mobileOpen, setMobileOpen] = useState(!!me?.numberNeeded);
  const [first] = useState(!!me?.numberNeeded);   // the number form stays on top until the person leaves the page
  if (!me) return null; // Require only renders this page for a signed-in technician or admin
  return (
    <main className="form">
      <h1>اطلاعات من</h1>
      {first && <div className={me.numberNeeded ? "note" : "note ok"} role="status">{me.numberNeeded && me.inside ? "این شخص هنوز شمارهٔ موبایلش را تأیید نکرده؛ تا آن موقع بخش‌های کاری او بسته است." : me.numberNeeded ? "برای شروع کار، اول شمارهٔ موبایلت را تأیید کن. تا آن موقع بخش‌های کاری بسته است."
        : <>شماره‌ات تأیید شد. <Link to="/dashboard/office/start">رفتن به کارها</Link></>}</div>}
      {first && !me.inside && <Card title="موبایل" icon="phone"><MobileSection open={mobileOpen} onOpen={() => setMobileOpen(true)} onClose={() => setMobileOpen(false)} quiet /></Card>}
      <Card title="نام" icon="user">
        <p>{faDigits(me.name)}</p>
        {me.role === "technician" && <p className="muted small">برای اصلاح نام درخواست اصلاح بفرست.</p>}
      </Card>
      {me.role === "admin" && (admin || jobs.length > 0) && <Card title="کارهای من" icon="user">
        {admin ? <p><strong>مدیر کل</strong><span className="muted small"> · همهٔ بخش‌ها، دسترسی‌ها و تنظیمات.</span></p>
          : <ul className="plain">{myJobs(jobs).map((d) => <li key={d.name}><strong>{d.name}</strong><span className="muted small"> · {d.text}</span></li>)}</ul>}
        <p className="muted small">اگر بخشی در منو نیست، کارهایت به آن دسترسی ندارند؛ از مدیر کل بخواه دسترسی‌ات را عوض کند.</p>
      </Card>}
      <Security withoutMobile={first} />
      {me.role === "technician" && (me.applicationStatus === "approved" ? <><WorkProfileSection /><ChangeRequestsSection approved /></> : <ChangeRequestsSection approved={false} />)}
    </main>
  );
}

interface WorkProfile { skills: string[]; tools: string[]; onSite: boolean; serviceArea: string | null; preferredHours: string | null }

/** The five fields an approved technician may still change (same wording as the application form); the rest stays with the review. */
function WorkProfileSection() {
  const [f, setF] = useState<{ skills: string[]; tools: string[]; onSite: boolean; serviceArea: string; preferredHours: string } | null>(null);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  useEffect(() => {
    api<{ profile: WorkProfile }>("/api/technician/account").then(({ profile: p }) =>
      setF({ ...p, serviceArea: p.serviceArea ?? "", preferredHours: p.preferredHours ?? "" }), act.setError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggle = (k: "skills" | "tools", v: string) => f && setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] });
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!f) return;
    setSaved(false);
    await act.run(async () => {
      await api("/api/technician/profile", { method: "PUT", json: {
        skills: f.skills, tools: f.tools, onSite: f.onSite, serviceArea: f.onSite ? f.serviceArea.trim() : null, preferredHours: f.preferredHours.trim(),
      } });
      setSaved(true);
    });
  }
  return (
    <Card title="پروفایل کاری" icon="wrench">
      {f && (
        <form onSubmit={save}>
          <p className="field"><strong>در چه کارهایی مهارت داری؟</strong></p>
          <div className="chips">{Object.entries(SKILLS).map(([k, v]) =>
            <label key={k} className="chip"><input type="checkbox" checked={f.skills.includes(k)} onChange={() => toggle("skills", k)} />{v}</label>)}</div>
          <p className="field mt-14"><strong>با کدام برنامهٔ اتصال کار می‌کنی؟</strong></p>
          <div className="chips">{Object.entries(TOOLS).map(([k, v]) =>
            <label key={k} className="chip"><input type="checkbox" checked={f.tools.includes(k)} onChange={() => toggle("tools", k)} />{v}</label>)}</div>
          <label className="check"><input type="checkbox" checked={f.onSite} onChange={(e) => setF({ ...f, onSite: e.target.checked })} />
            <span>برای کار حضوری (مراجعه به محل مشتری) هم آماده‌ام.</span></label>
          {f.onSite && <label className="field"><span>محدودهٔ کار حضوری (شهر و محله‌ها)</span>
            <input type="text" required maxLength={200} value={f.serviceArea} onChange={(e) => setF({ ...f, serviceArea: e.target.value })} /></label>}
          <label className="field"><span>ساعت‌هایی که معمولاً در دسترسی (اختیاری؛ فقط برای برنامه‌ریزی)</span>
            <input type="text" maxLength={200} value={f.preferredHours} onChange={(e) => setF({ ...f, preferredHours: e.target.value })} /></label>
          <AccountError error={act.error} />
          {saved && <div className="note ok" role="status">ذخیره شد.</div>}
          <button className="btn-primary" disabled={act.busy}>ذخیرهٔ پروفایل کاری</button>
        </form>
      )}
      {!f && <AccountError error={act.error} />}
    </Card>
  );
}

interface ChangeRequest { id: string; subject: string; note: string; newName: string | null; hasFile: boolean; status: string; reason: string | null; createdAt: string }
const MAX_BYTES = 10 * 1024 * 1024;

/** Name and document corrections go through an admin (spec §7): one open request per subject, withdraw while open. Before approval: name only. */
function ChangeRequestsSection({ approved }: { approved: boolean }) {
  const [items, setItems] = useState<ChangeRequest[] | null>(null);
  const [subject, setSubject] = useState("name");
  const [note, setNote] = useState("");
  const [newName, setNewName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [sent, setSent] = useState(false);
  const act = useAction();
  const load = () => (approved ? api<{ changeRequests: ChangeRequest[] }>("/api/technician/account").then((a) => a.changeRequests)
    : api<ChangeRequest[]>("/api/technician/change-requests")).then(setItems, act.setError);
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  async function submit(e: FormEvent) {
    e.preventDefault();
    setSent(false);
    if (file && file.size > MAX_BYTES) { act.setError(new ApiError(400, "FILE_TOO_LARGE", null)); return; }
    if (file && !/\.(jpe?g|png)$/i.test(file.name)) { act.setError(new ApiError(400, "FILE_TYPE_NOT_ALLOWED", null)); return; }
    const body = new FormData();
    body.append("subject", subject);
    body.append("note", note.trim());
    if (subject === "name") body.append("newName", newName.trim());
    if (file) body.append("file", file);
    await act.run(async () => {
      await api("/api/technician/change-requests", { method: "POST", body });
      setNote(""); setNewName(""); setFile(null); setFileKey((k) => k + 1); setSent(true);
      await load();
    });
  }
  const withdraw = (id: string) => act.run(async () => { await api(`/api/technician/change-requests/${id}/withdraw`, { method: "POST" }); await load(); });
  return (
    <Card title="درخواست اصلاح" icon="list">
      <p className="muted small">{approved ? "نام و مدارکت" : "نامت"} را فقط مدیر می‌تواند عوض کند. اینجا بنویس چه چیزی اصلاح شود؛ نتیجه همین‌جا نشان داده می‌شود.</p>
      {items && items.length > 0 && <ul className="plain cr-list">{items.map((r) => (
        <li key={r.id}>
          <div className="spread"><strong>{CR_SUBJECT[r.subject] ?? r.subject}</strong><StatusBadge domain="change" status={r.status} /></div>
          {r.newName && <p className="small">نام جدید: {r.newName}</p>}
          <p className="small muted">{r.note}</p>
          {r.status === "rejected" && r.reason && <p className="note bad small">دلیل رد: {r.reason}</p>}
          {r.status === "open" && <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void withdraw(r.id)}>پس گرفتن</button>}
        </li>))}</ul>}
      <form onSubmit={submit}>
        <label className="field"><span>چه چیزی اصلاح شود؟</span>
          <select value={subject} onChange={(e) => setSubject(e.target.value)}>
            {Object.entries(CR_SUBJECT).filter(([k]) => approved || k === "name").map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {subject === "name" && <label className="field"><span>نام جدید</span>
          <input type="text" required minLength={3} maxLength={100} value={newName} onChange={(e) => setNewName(e.target.value)} /></label>}
        <label className="field"><span>توضیح</span>
          <textarea required maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <label className="field"><span>فایل</span>
          <input key={fileKey} type="file" accept=".jpg,.jpeg,.png" required={subject !== "name"} onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <p className="muted small">{subject === "name" ? "فایل برای تغییر نام اختیاری است. " : ""}فقط عکس JPG یا PNG تا ۱۰ مگابایت.</p>
        <AccountError error={act.error} />
        {sent && <div className="note ok" role="status">درخواستت ثبت شد.</div>}
        <button className="btn-ghost" disabled={act.busy}>ارسال درخواست</button>
      </form>
    </Card>
  );
}
