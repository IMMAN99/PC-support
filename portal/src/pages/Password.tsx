import { useState, type FormEvent, useEffect } from "react";
import { Button, Input } from "glisse";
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
            <Input size="lg" type="email" dir="ltr" required value={email} onValueChange={(v) => setEmail(v)} /></label>
          <ErrorNote error={error} />
          <Button type="submit" className="block" variant="filled" disabled={busy}>فرستادن پیوند</Button>
        </form>
      )}
      <p className="small"><Link to="/signin">بازگشت به ورود</Link></p>
    </EntryLayout>
  );
}

export function Reset() {
  const [params] = useSearchParams();
  const [token] = useState(() => params.get("token") ?? ""); // read once: the address bar loses it below
  // The token works like a password for an hour: keep it out of the address bar, history and later Referer headers (audit C-6).
  useEffect(() => { if (window.location.search.includes("token=")) window.history.replaceState(window.history.state, "", window.location.pathname); }, []);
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
            <Input size="lg" type="password" dir="ltr" autoComplete="new-password" required minLength={12} value={password} onValueChange={(v) => setPassword(v)} /></label>
          <ErrorNote error={error} />
          <Button type="submit" className="block" variant="filled" disabled={busy}>ذخیره</Button>
        </form>
      )}
    </EntryLayout>
  );
}
