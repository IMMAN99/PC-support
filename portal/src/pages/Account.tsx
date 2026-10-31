import { useState, type FormEvent } from "react";
import { api, latinDigits } from "../api";
import { useSession } from "../session";
import { Card, DevMessages, ErrorNote, useAction } from "../components/ui";

/** «اطلاعات من» for technicians and admins (spec §4): name read-only; username, email, mobile and password by the owner. */
export function Account() {
  const { me } = useSession();
  if (!me) return null; // Require only renders this page for a signed-in technician or admin
  return (
    <main>
      <h1>اطلاعات من</h1>
      <Card title="نام">
        <p>{me.name}</p>
        {me.role === "technician" && <p className="muted small">برای اصلاح نام درخواست اصلاح بفرست.</p>}
      </Card>
      <UsernameSection />
      <EmailSection />
      <MobileSection />
      <PasswordSection />
    </main>
  );
}

function UsernameSection() {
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
      setSaved(true);
    });
  }
  return (
    <Card title="نام کاربری">
      <form onSubmit={save}>
        <label className="field"><span>نام کاربری</span>
          <input type="text" dir="ltr" required minLength={3} maxLength={30} value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <ErrorNote error={act.error} />
        {saved && <div className="note ok" role="status">ذخیره شد.</div>}
        <button className="btn-primary" disabled={act.busy}>ذخیرهٔ نام کاربری</button>
      </form>
    </Card>
  );
}

function EmailSection() {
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
      setSentTo(null); setNewEmail(""); setCode(""); setDone(true);
    });
  }
  return (
    <Card title="ایمیل">
      <p className="mono">{me?.email}</p>
      {!sentTo ? (
        <form onSubmit={send}>
          <label className="field"><span>ایمیل جدید</span>
            <input type="email" dir="ltr" required maxLength={254} value={newEmail} onChange={(e) => setNewEmail(e.target.value)} /></label>
          <ErrorNote error={act.error} />
          {done && <div className="note ok" role="status">ایمیل عوض شد.</div>}
          <button className="btn-primary" disabled={act.busy}>ارسال کد</button>
        </form>
      ) : (
        <form onSubmit={confirm}>
          {/* The server answers the same for a taken address (no enumeration), so the wording cannot promise delivery. */}
          <p className="muted small">اگر <span className="mono">{sentTo}</span> برای حساب دیگری ثبت نشده باشد، کد ۶ رقمی به آن فرستاده شد. کد ۵ دقیقه اعتبار دارد. بعد از تغییر، به ایمیل فعلی‌ات خبر می‌دهیم.</p>
          <label className="field"><span>کد ایمیل</span>
            <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <ErrorNote error={act.error} />
          <div className="row">
            <button className="btn-primary" disabled={act.busy}>تأیید ایمیل</button>
            <button type="button" className="btn-ghost" onClick={() => { setSentTo(null); setCode(""); act.setError(null); }}>ایمیل دیگر</button>
          </div>
        </form>
      )}
    </Card>
  );
}

function MobileSection() {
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
      await api("/api/auth/phone-number/send-otp", { method: "POST", json: { phoneNumber: n } });
      setSentTo(n); setTick((t) => t + 1);
    });
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => {
      await api("/api/auth/phone-number/verify", { method: "POST", json: { phoneNumber: sentTo, code: latinDigits(code.trim()), updatePhoneNumber: true } });
      await refresh();
      setSentTo(null); setMobile(""); setCode(""); setDone(true);
    });
  }
  return (
    <Card title="موبایل">
      <p className="mono">{me?.phoneNumber ?? "ثبت نشده"}</p>
      {!sentTo ? (
        <form onSubmit={send}>
          <label className="field"><span>شمارهٔ موبایل جدید</span>
            <input type="tel" dir="ltr" inputMode="tel" placeholder="09xxxxxxxxx" required value={mobile} onChange={(e) => setMobile(e.target.value)} /></label>
          {act.error instanceof Error && act.error.message === "bad"
            ? <div className="note bad" role="alert">شمارهٔ موبایل را درست وارد کن؛ ۱۱ رقم و با ۰۹ شروع شود.</div>
            : <ErrorNote error={act.error} />}
          {done && <div className="note ok" role="status">شمارهٔ موبایل عوض شد.</div>}
          <button className="btn-primary" disabled={act.busy}>ارسال کد</button>
        </form>
      ) : (
        <form onSubmit={confirm}>
          <p className="muted small">کد ۶ رقمی به <span className="mono">{sentTo}</span> فرستاده شد. کد ۵ دقیقه اعتبار دارد.</p>
          <label className="field"><span>کد پیامک</span>
            <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <ErrorNote error={act.error} />
          <div className="row">
            <button className="btn-primary" disabled={act.busy}>تأیید شماره</button>
            <button type="button" className="btn-ghost" onClick={() => { setSentTo(null); setCode(""); act.setError(null); }}>شمارهٔ دیگر</button>
          </div>
        </form>
      )}
      <DevMessages phone={sentTo ?? undefined} refreshKey={tick} />
    </Card>
  );
}

const EMPTY_PASSWORDS = { current: "", next: "", repeat: "" };

function PasswordSection() {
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
      setF(EMPTY_PASSWORDS); setDone(true);
    });
  }
  return (
    <Card title="رمز عبور">
      <form onSubmit={save}>
        <label className="field"><span>رمز فعلی</span>
          <input type="password" autoComplete="current-password" required maxLength={128} value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>
        <label className="field"><span>رمز جدید</span>
          <input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="field"><span>تکرار رمز جدید</span>
          <input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} /></label>
        <p className="muted small">حداقل ۱۲ حرف. بعد از تغییر رمز، از همهٔ دستگاه‌های دیگر خارج می‌شوی.</p>
        {mismatch && <div className="note bad" role="alert">رمز جدید و تکرارش یکی نیستند.</div>}
        <ErrorNote error={act.error} />
        {done && <div className="note ok" role="status">رمز عوض شد. از بقیهٔ دستگاه‌ها خارج شدی.</div>}
        <button className="btn-primary" disabled={act.busy}>تغییر رمز</button>
      </form>
    </Card>
  );
}
