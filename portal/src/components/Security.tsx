import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { api, ApiError, faDigits, latinDigits } from "../api";
import { errorText } from "../fa";
import { useSession, type Me } from "../session";
import { FreshError as AccountError } from "./FreshError";
import { Card, DevMessages, NoCodeHint, useAction, useConfirm } from "./ui";

/** «ورود و امنیت»: how a person signs in, for customers and workers alike (login step 2b). */
export function Security({ withoutMobile }: { withoutMobile?: boolean }) {
  const { me } = useSession();
  const [editing, setEditing] = useState<Section | null>(null);   // DES-15: one section is editable at a time
  const edit = (k: Section): Edit => ({ open: editing === k, onOpen: () => setEditing(k), onClose: () => setEditing((c) => (c === k ? null : c)) });
  if (me?.inside) return null;   // closed inside another account
  return (
    <Card title="ورود و امنیت" icon="shield">
      <UsernameSection {...edit("username")} />
      <PasswordSection {...edit("password")} />
      <StepSection {...edit("step")} />
      <EmailSection {...edit("email")} />
      {!withoutMobile && <MobileSection {...edit("mobile")} />}
    </Card>
  );
}

/** What a technician's account needs and this one lacks («حساب کاری», the first step of an application). A finished piece stays in sight. */
export function WorkAccount({ children }: { children?: ReactNode }) {
  const { me } = useSession();
  const missing = missingPieces(me);
  const [asked] = useState(missing);
  const piece = (k: Section): Edit => ({ open: missing.includes(k), onOpen: () => {}, onClose: () => {}, needed: true });
  return (
    <Card title="حساب کاری" icon="shield">
      <p className="muted small">برای کار با ما، رمز و ایمیل تأییدشده لازم است.</p>
      {asked.includes("username") && <UsernameSection {...piece("username")} />}
      {asked.includes("password") && <PasswordSection {...piece("password")} />}
      {asked.includes("email") && <EmailSection {...piece("email")} />}
      {asked.includes("mobile") && <MobileSection {...piece("mobile")} onClose={undefined} />}
      {children}
    </Card>
  );
}
export const missingPieces = (me: Me | null): Section[] => (me ? [!me.username && "username", me.hasPassword === false && "password", !me.emailConfirmed && "email", !me.phoneNumber && "mobile"] : []).filter((x): x is Section => !!x);

const Row = ({ title, children }: { title: string; children: ReactNode }) => <div className="sec-row"><h3>{title}</h3>{children}</div>;
const Value = ({ v }: { v: string | null | undefined }) => (v ? <p className="mono">{v}</p> : <p className="muted">ثبت نشده</p>);

type Section = "username" | "password" | "step" | "email" | "mobile";
/** needed: asked for on another page, so there is nothing to cancel. */
interface Edit { open: boolean; onOpen: () => void; onClose: () => void; needed?: boolean }
const EditButton = ({ what, onOpen }: { what: string; onOpen: () => void }) =>
  <button type="button" className="btn-ghost" aria-label={`ویرایش ${what}`} onClick={onOpen}>ویرایش</button>;

function UsernameSection({ open, onOpen, onClose, needed }: Edit) {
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
    <Row title="نام کاربری">
      {!open ? <div className="spread"><Value v={me?.displayUsername} /><EditButton what="نام کاربری" onOpen={() => { setSaved(false); onOpen(); }} /></div> : <form onSubmit={save}>
        <label className="field"><span>نام کاربری</span>
          <input type="text" dir="ltr" required minLength={3} maxLength={30} value={username} onChange={(e) => setUsername(e.target.value)} /></label>
        <AccountError error={act.error} />
        <div className="row"><button className="btn-ghost" disabled={act.busy}>ذخیرهٔ نام کاربری</button>
          {!needed && <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>}</div>
      </form>}
      {saved && !open && <div className="note ok" role="status">ذخیره شد.</div>}
    </Row>
  );
}

function EmailSection({ open, onOpen, onClose, needed }: Edit) {
  const { me, refresh } = useSession();
  const email = me?.email.endsWith("@customer.invalid") ? null : me?.email;   // a customer who gave none has a placeholder
  const { confirm: ask, dialog } = useConfirm();
  const [newEmail, setNewEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [asked, setAsked] = useState(false), [password, setPassword] = useState("");
  const [done, setDone] = useState("");
  const act = useAction();
  const proof = asked ? { password } : {};
  async function remove() {
    if (!await ask({ title: "ایمیل حذف شود؟", message: "اگر شماره‌ات را از دست بدهی، دیگر با ایمیل نمی‌توانی حسابت را پس بگیری.", confirmLabel: "حذف ایمیل", destructive: true })) return;
    await act.run(async () => { await api("/api/account/email", { method: "DELETE" }); await refresh(); setDone("ایمیل حذف شد."); onClose(); });
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    setDone("");
    const to = newEmail.trim();
    await act.run(async () => {
      try { await api("/api/auth/email-otp/request-email-change", { humanCheck: true, method: "POST", json: { newEmail: to, ...proof } }); }
      catch (e) { if (e instanceof ApiError && e.code === "PASSWORD_FOR_EMAIL") { setAsked(true); return; } throw e; }   // signed in with an SMS code alone
      setSentTo(to);
    });
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => {
      await api("/api/auth/email-otp/change-email", { method: "POST", json: { newEmail: sentTo, otp: latinDigits(code.trim()), ...proof } });
      await refresh();
      setSentTo(null); setNewEmail(""); setCode(""); setAsked(false); setPassword(""); setDone(email ? "ایمیل عوض شد." : "ایمیل ثبت شد."); onClose();
    });
  }
  return (
    <Row title="ایمیل">
      <div className="spread"><Value v={email} />{!open && <EditButton what="ایمیل" onOpen={() => { setDone(""); onOpen(); }} />}</div>
      {done && !open && <div className="note ok" role="status">{done}</div>}
      {!email && !needed && <p className="muted small">اختیاری؛ اگر شماره‌ات را از دست بدهی، با آن حسابت را پس می‌گیری.</p>}
      {!open ? null : !sentTo ? (
        <form onSubmit={send}>
          <label className="field"><span>ایمیل جدید</span>
            <input type="email" dir="ltr" required maxLength={254} value={newEmail} onChange={(e) => setNewEmail(e.target.value)} /></label>
          {asked && <label className="field"><span>برای ثبت ایمیل تازه، رمزت را بنویس.</span>
            <input type="password" dir="ltr" autoComplete="current-password" autoFocus required maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} /></label>}
          <AccountError error={act.error} />
          <div className="row"><button className="btn-ghost" disabled={act.busy}>ارسال کد</button>
            {!needed && <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>}
            {email && me?.role === "customer" && !me.workWallet && <button type="button" className="btn-danger-link" disabled={act.busy} onClick={() => void remove()}>حذف ایمیل</button>}</div>
        </form>
      ) : (
        <form onSubmit={confirm}>
          {/* The server answers the same for a taken address (no enumeration), so the wording cannot promise delivery. */}
          <p className="muted small">اگر <span className="mono">{sentTo}</span> برای حساب دیگری ثبت نشده باشد، کد ۶ رقمی به آن فرستاده شد. کد ۵ دقیقه اعتبار دارد.{email && " بعد از تغییر، به ایمیل فعلی‌ات خبر می‌دهیم."}</p>
          <label className="field"><span>کد ایمیل</span>
            <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <AccountError error={act.error} />
          <div className="row">
            <button className="btn-ghost" disabled={act.busy}>تأیید ایمیل</button>
            <button type="button" className="btn-ghost" onClick={() => { setSentTo(null); setCode(""); act.setError(null); }}>ایمیل دیگر</button>
          </div>
        </form>
      )}
      {dialog}
    </Row>
  );
}

/** The second step. A customer may switch the SMS code and the app on or off; a worker always has one, and an owner only the app. */
function StepSection({ open, onOpen, onClose }: Edit) {
  const { me, refresh } = useSession();
  const [password, setPassword] = useState(""), [smsPassword, setSmsPassword] = useState("");
  const act = useAction();
  if (!me) return null;
  const worker = me.role === "admin" || !!me.workWallet || (me.role === "technician" && ["approved", "suspended", "revoked"].includes(me.applicationStatus ?? ""));
  const sms = worker ? !me.isOwner && !!me.phoneNumber : !!me.smsStep, on = [me.twoFactorEnabled && "برنامهٔ کدساز", sms && "کد پیامکی"].filter(Boolean).join(" یا ");
  const switchSms = (e?: FormEvent) => { e?.preventDefault(); void act.run(async () => {
    await api("/api/account/sms-step", { method: "POST", json: me.smsStep ? { on: false } : { on: true, password: smsPassword } });
    setSmsPassword(""); await refresh();
  }); };
  const appOff = (e: FormEvent) => { e.preventDefault(); void act.run(async () => {
    await api("/api/auth/two-factor/disable", { method: "POST", json: { password } });
    setPassword(""); await refresh();
  }); };
  return (
    <Row title="مرحلهٔ دوم ورود">
      <div className="spread"><p role="status">{on ? `روشن: بعد از رمز، ${on}.` : "خاموش: فقط با کد پیامکی یا رمز وارد می‌شوی."}</p>
        {!open && !me.isOwner && me.hasPassword !== false && <EditButton what="مرحلهٔ دوم ورود" onOpen={onOpen} />}</div>
      {me.isOwner && <p className="muted small">{errorText("OWNER_NEEDS_APP")}</p>}
      {me.hasPassword === false && <p className="muted small">اول برای حسابت رمز بگذار.</p>}
      {open && <>
        {me.twoFactorEnabled && <form onSubmit={appOff}>
          <label className="field"><span>برای خاموش کردن برنامه، رمزت را بنویس</span>
            <input type="password" dir="ltr" autoComplete="current-password" required maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <button className="btn-ghost" disabled={act.busy}>برنامهٔ کدساز را خاموش کن</button>
        </form>}
        {me.role === "customer" && !worker && !me.smsStep && <form onSubmit={switchSms}>
          <label className="field"><span>برای روشن کردن کد پیامکی، رمزت را بنویس</span>
            <input type="password" dir="ltr" autoComplete="current-password" required maxLength={128} value={smsPassword} onChange={(e) => setSmsPassword(e.target.value)} /></label>
          <button className="btn-ghost" disabled={act.busy}>کد پیامکی را روشن کن</button>
        </form>}
        <AccountError error={act.error} />
        <div className="row mt-12">
          {!me.twoFactorEnabled && <Link className="btn btn-ghost" to="/setup">برنامهٔ کدساز را فعال می‌کنم</Link>}
          {me.role === "customer" && !worker && me.smsStep && <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => switchSms()}>کد پیامکی را خاموش کن</button>}
          <button type="button" className="btn-ghost" onClick={onClose}>بستن</button>
        </div>
      </>}
    </Row>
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
    <Row title="موبایل">
      <div className="spread"><Value v={me?.phoneNumber && faDigits(me.phoneNumber)} />{!open && <EditButton what="موبایل" onOpen={() => { setDone(false); onOpen(); }} />}</div>
      {done && !open && !quiet && <div className="note ok" role="status">شمارهٔ موبایل عوض شد. از بقیهٔ دستگاه‌ها خارج شدی.</div>}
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
      {sentTo && <DevMessages phone={sentTo} refreshKey={tick} />}
    </Row>
  );
}

const EMPTY_PASSWORDS = { current: "", next: "", repeat: "" };

function PasswordSection({ open, onOpen, onClose, needed }: Edit) {
  const { me, refresh } = useSession();
  const first = me?.hasPassword === false;   // a customer who signed in by SMS so far
  const [f, setF] = useState(EMPTY_PASSWORDS);
  const [done, setDone] = useState("");
  const [mismatch, setMismatch] = useState(false);
  const act = useAction();
  async function save(e: FormEvent) {
    e.preventDefault();
    setDone("");
    setMismatch(f.next !== f.repeat);
    if (f.next !== f.repeat) return;
    await act.run(async () => {
      if (first) await api("/api/account/password", { method: "POST", json: { password: f.next } });
      else await api("/api/auth/change-password", { method: "POST", json: { currentPassword: f.current, newPassword: f.next } });
      if (first) await refresh();
      setF(EMPTY_PASSWORDS); setDone(first ? "رمز ذخیره شد." : "رمز عوض شد."); onClose();
    });
  }
  return (
    <Row title="رمز عبور">
      {!open ? <div className="spread"><p className="muted">{first ? "هنوز رمز نگذاشته‌ای." : "رمز عبور تنظیم شده است."}</p><EditButton what="رمز عبور" onOpen={() => { setDone(""); onOpen(); }} /></div> : <form onSubmit={save}>
        {!first && <label className="field"><span>رمز فعلی</span>
          <input type="password" autoComplete="current-password" required maxLength={128} value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></label>}
        <label className="field"><span>رمز جدید</span>
          <input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="field"><span>تکرار رمز جدید</span>
          <input type="password" autoComplete="new-password" required minLength={12} maxLength={128} value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} /></label>
        <p className="muted small">حداقل ۱۲ حرف. {first ? "بعد از گذاشتن رمز" : "بعد از تغییر رمز"}، از همهٔ دستگاه‌های دیگر خارج می‌شوی.</p>
        {mismatch && <div className="note bad" role="alert">رمز جدید و تکرارش یکی نیستند.</div>}
        <AccountError error={act.error} />
        <div className="row"><button className="btn-ghost" disabled={act.busy}>{first ? "ذخیرهٔ رمز" : "تغییر رمز"}</button>
          {!needed && <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>}</div>
      </form>}
      {done && !open && <div className="note ok" role="status">{done} از بقیهٔ دستگاه‌ها خارج شدی.</div>}
    </Row>
  );
}
