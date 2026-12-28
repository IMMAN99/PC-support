import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, ApiError, faDigits, latinDigits } from "../api";
import { CR_STATUS, CR_SUBJECT, SKILLS, STAFF_ROLE, STAFF_ROLE_JOB, TOOLS } from "../fa";
import { usePermissions, useSession } from "../session";
import { FreshError as AccountError } from "../components/FreshError";
import { Card, DevMessages, ErrorNote, NoCodeHint, useAction, StatusBadge } from "../components/ui";

/** «اطلاعات من» for technicians and admins (spec §4): name read-only; username, email, mobile and password by the owner. */
export function Account() {
  const { me } = useSession();
  const { roles } = usePermissions();
  const [editing, setEditing] = useState<Section | null>(me?.numberNeeded ? "mobile" : null);   // DES-15: one section is editable at a time
  const [first] = useState(!!me?.numberNeeded);   // the number form stays on top until the person leaves the page
  if (!me) return null; // Require only renders this page for a signed-in technician or admin
  const edit = (k: Section): Edit => ({ open: editing === k, onOpen: () => setEditing(k), onClose: () => setEditing((c) => (c === k ? null : c)) });
  return (
    <main className="form">
      <h1>اطلاعات من</h1>
      {first && <div className={me.numberNeeded ? "note" : "note ok"} role="status">{me.numberNeeded ? "برای شروع کار، اول شمارهٔ موبایلت را تأیید کن. تا آن موقع بخش‌های کاری بسته است."
        : <>شماره‌ات تأیید شد. <Link to="/admin/start">رفتن به کارها</Link></>}</div>}
      {first && <MobileSection {...edit("mobile")} quiet />}
      <Card title="نام" icon="user">
        <p>{faDigits(me.name)}</p>
        {me.role === "technician" && <p className="muted small">برای اصلاح نام درخواست اصلاح بفرست.</p>}
      </Card>
      {me.role === "admin" && roles.length > 0 && <Card title="نقش‌های من" icon="user">
        <ul className="plain">{roles.map((r) => <li key={r}><strong>{STAFF_ROLE[r] ?? r}</strong><span className="muted small"> · {STAFF_ROLE_JOB[r] ?? ""}</span></li>)}</ul>
        <p className="muted small">اگر بخشی در منو نیست، نقش‌هایت به آن دسترسی ندارند؛ از مدیر کل بخواه نقشت را عوض کند.</p>
      </Card>}
      <UsernameSection {...edit("username")} />
      <EmailSection {...edit("email")} />
      {!first && <MobileSection {...edit("mobile")} />}
      <PasswordSection {...edit("password")} />
      {me.role === "technician" && (me.applicationStatus === "approved" ? <><WorkProfileSection /><ChangeRequestsSection approved /></> : <ChangeRequestsSection approved={false} />)}
    </main>
  );
}

type Section = "username" | "email" | "mobile" | "password";
interface Edit { open: boolean; onOpen: () => void; onClose: () => void }
const EditButton = ({ what, onOpen }: { what: string; onOpen: () => void }) =>
  <button type="button" className="btn-ghost" aria-label={`ویرایش ${what}`} onClick={onOpen}>ویرایش</button>;

function UsernameSection({ open, onOpen, onClose }: Edit) {
  const { me, refresh } = useSession();
  const [username, setUsername] = useState(me?.displayUsername ?? "");
  const [saved, setSaved] = useState(false);
  const act = useAction();
  async function save(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    const typed = username.trim();
    await act.run(async () => {
      await api("/api/auth/update-user", { method: "POST", json: { username: typed, displayUsername: typed } });
      await refresh();
      setSaved(true); onClose();
    });
  }
  return (
    <Card title="نام کاربری" icon="user">
      {!open ? <div className="spread"><p className="mono">{me?.displayUsername}</p><EditButton what="نام کاربری" onOpen={() => { setSaved(false); onOpen(); }} /></div> : <form onSubmit={save}>
        <label className="field"><span>نام کاربری</span>
          <input type="text" dir="ltr" required minLength={3} maxLength={30} value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <AccountError error={act.error} />
        <div className="row"><button className="btn-ghost" disabled={act.busy}>ذخیرهٔ نام کاربری</button>
          <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button></div>
      </form>}
      {saved && !open && <div className="note ok" role="status">ذخیره شد.</div>}
    </Card>
  );
}

function EmailSection({ open, onOpen, onClose }: Edit) {
  const { me, refresh } = useSession();
  const [newEmail, setNewEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [done, setDone] = useState(false);
  const act = useAction();
  async function send(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    const to = newEmail.trim();
    await act.run(async () => {
      await api("/api/auth/email-otp/request-email-change", { method: "POST", json: { newEmail: to } });
      setSentTo(to);
    });
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => {
      await api("/api/auth/email-otp/change-email", { method: "POST", json: { newEmail: sentTo, otp: latinDigits(code.trim()) } });
      await refresh();
      setSentTo(null); setNewEmail(""); setCode(""); setDone(true); onClose();
    });
  }
  return (
    <Card title="ایمیل" icon="inbox">
      <div className="spread"><p className="mono">{me?.email}</p>{!open && <EditButton what="ایمیل" onOpen={() => { setDone(false); onOpen(); }} />}</div>
      {done && !open && <div className="note ok" role="status">ایمیل عوض شد.</div>}
      {!open ? null : !sentTo ? (
        <form onSubmit={send}>
          <label className="field"><span>ایمیل جدید</span>
            <input type="email" dir="ltr" required maxLength={254} value={newEmail} onChange={(e) => setNewEmail(e.target.value)} /></label>
          <AccountError error={act.error} />
          <div className="row"><button className="btn-ghost" disabled={act.busy}>ارسال کد</button>
            <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button></div>
        </form>
      ) : (
        <form onSubmit={confirm}>
          {/* The server answers the same for a taken address (no enumeration), so the wording cannot promise delivery. */}
          <p className="muted small">اگر <span className="mono">{sentTo}</span> برای حساب دیگری ثبت نشده باشد، کد ۶ رقمی به آن فرستاده شد. کد ۵ دقیقه اعتبار دارد. بعد از تغییر، به ایمیل فعلی‌ات خبر می‌دهیم.</p>
          <label className="field"><span>کد ایمیل</span>
            <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <AccountError error={act.error} />
          <div className="row">
            <button className="btn-ghost" disabled={act.busy}>تأیید ایمیل</button>
            <button type="button" className="btn-ghost" onClick={() => { setSentTo(null); setCode(""); act.setError(null); }}>ایمیل دیگر</button>
          </div>
        </form>
      )}
    </Card>
  );
}

export function MobileSection({ open, onOpen, onClose, quiet }: Omit<Edit, "onClose"> & { onClose?: () => void; quiet?: boolean }) {
  const { me, refresh } = useSession();
  const [mobile, setMobile] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [done, setDone] = useState(false);
  const [tick, setTick] = useState(0);
  const act = useAction();
  async function send(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    const n = latinDigits(mobile.trim());
    if (!/^09\d{9}$/.test(n)) { act.setError(new Error("bad")); return; }
    await act.run(async () => {
      await api("/api/auth/phone-number/send-otp", { humanCheck: true, method: "POST", json: { phoneNumber: n } });
      setSentTo(n); setTick((t) => t + 1);
    });
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => {
      await api("/api/auth/phone-number/verify", { method: "POST", json: { phoneNumber: sentTo, code: latinDigits(code.trim()), updatePhoneNumber: true } });
      await refresh();
      setSentTo(null); setMobile(""); setCode(""); setDone(true); onClose?.();
    });
  }
  return (
    <Card title="موبایل" icon="phone">
      <div className="spread"><p className="mono">{me?.phoneNumber ? faDigits(me.phoneNumber) : "ثبت نشده"}</p>{!open && <EditButton what="موبایل" onOpen={() => { setDone(false); onOpen(); }} />}</div>
      {done && !open && !quiet && <div className="note ok" role="status">شمارهٔ موبایل عوض شد.</div>}
      {!open ? null : !sentTo ? (
        <form onSubmit={send}>
          <label className="field"><span>{me?.phoneNumber ? "شمارهٔ موبایل جدید" : "شمارهٔ موبایل"}</span>
            <input type="tel" dir="ltr" inputMode="tel" placeholder="09xxxxxxxxx" required value={mobile} onChange={(e) => setMobile(e.target.value)} /></label>
          {act.error instanceof Error && act.error.message === "bad"
            ? <div className="note bad" role="alert">شمارهٔ موبایل را درست وارد کن؛ ۱۱ رقم و با ۰۹ شروع شود.</div>
            : <AccountError error={act.error} />}
          <div className="row"><button className="btn-ghost" disabled={act.busy}>ارسال کد</button>
            {onClose && <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>}</div>
        </form>
      ) : (
        <form onSubmit={confirm}>
          <p className="muted small">کد ۶ رقمی به <span className="mono">{sentTo}</span> فرستاده شد. کد ۵ دقیقه اعتبار دارد.</p>
          <NoCodeHint />
          <label className="field"><span>کد پیامک</span>
            <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <AccountError error={act.error} />
          <div className="row">
            <button className="btn-ghost" disabled={act.busy}>تأیید شماره</button>
            <button type="button" className="btn-ghost" onClick={() => { setSentTo(null); setCode(""); act.setError(null); }}>شمارهٔ دیگر</button>
          </div>
        </form>
      )}
      <DevMessages phone={sentTo ?? undefined} refreshKey={tick} />
    </Card>
  );
}

const EMPTY_PASSWORDS = { current: "", next: "", repeat: "" };

function PasswordSection({ open, onOpen, onClose }: Edit) {
  const [f, setF] = useState(EMPTY_PASSWORDS);
  const [done, setDone] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const act = useAction();
  async function save(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    setMismatch(f.next !== f.repeat);
    if (f.next !== f.repeat) return;
    await act.run(async () => {
      await api("/api/auth/change-password", { method: "POST", json: { currentPassword: f.current, newPassword: f.next } });
      setF(EMPTY_PASSWORDS); setDone(true); onClose();
    });
  }
  return (
    <Card title="رمز عبور" icon="shield">
      {!open ? <div className="spread"><p className="muted">رمز عبور تنظیم شده است.</p><EditButton what="رمز عبور" onOpen={() => { setDone(false); onOpen(); }} /></div> : <form onSubmit={save}>
        <label className="field"><span>رمز فعلی</span>
          <input type="password" autoComplete="current-password" required maxLength={128} value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
        <label className="field"><span>رمز جدید</span>
          <input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="field"><span>تکرار رمز جدید</span>
          <input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} /></label>
        <p className="muted small">حداقل ۱۲ حرف. بعد از تغییر رمز، از همهٔ دستگاه‌های دیگر خارج می‌شوی.</p>
        {mismatch && <div className="note bad" role="alert">رمز جدید و تکرارش یکی نیستند.</div>}
        <AccountError error={act.error} />
        <div className="row"><button className="btn-ghost" disabled={act.busy}>تغییر رمز</button>
          <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button></div>
      </form>}
      {done && !open && <div className="note ok" role="status">رمز عوض شد. از بقیهٔ دستگاه‌ها خارج شدی.</div>}
    </Card>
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
