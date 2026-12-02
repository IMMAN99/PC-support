import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { api } from "../api";
import { ErrorNote, useAction } from "../components/ui";
import { EntryLayout } from "../components/Entry";

export function Forgot() {
  const { busy, error, run } = useAction();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api("/api/auth/request-password-reset", { humanCheck: true, method: "POST", json: { email: email.trim(), redirectTo: `${location.origin}/reset` } });
      setSent(true);
    });
  }
  return (
    <EntryLayout>
      <h2>فراموشی رمز عبور</h2>
      {sent ? (
        <div className="note ok">اگر این ایمیل حساب داشته باشد، پیوند تغییر رمز برایش فرستاده می‌شود.
          {import.meta.env.DEV && <><br />در نسخهٔ آزمایشی چیزی فرستاده نمی‌شود؛ مدیر پیوند را در «پیام‌های آزمایشی» می‌بیند.</>}</div>
      ) : (
        <form onSubmit={onSubmit} className="card">
          <label className="field"><span>ایمیل حسابت</span>
            <input type="email" dir="ltr" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <ErrorNote error={error} />
          <button className="btn-primary block" disabled={busy}>فرستادن پیوند</button>
        </form>
      )}
      <p className="small"><Link to="/signin">بازگشت به ورود</Link></p>
    </EntryLayout>
  );
}

export function Reset() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const { busy, error, run } = useAction();
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api("/api/auth/reset-password", { method: "POST", json: { newPassword: password, token } });
      setDone(true);
    });
  }
  if (!token || params.get("error")) return <EntryLayout><div className="note bad">این پیوند معتبر نیست یا منقضی شده است.</div><Link to="/forgot">درخواست پیوند جدید</Link></EntryLayout>;
  return (
    <EntryLayout>
      <h2>رمز عبور جدید</h2>
      {done ? <div className="note ok">رمزت عوض شد. <Link to="/signin">وارد شو</Link></div> : (
        <form onSubmit={onSubmit} className="card">
          <label className="field"><span>رمز جدید (حداقل ۱۲ حرف)</span>
            <input type="password" dir="ltr" autoComplete="new-password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <ErrorNote error={error} />
          <button className="btn-primary block" disabled={busy}>ذخیره</button>
        </form>
      )}
    </EntryLayout>
  );
}
