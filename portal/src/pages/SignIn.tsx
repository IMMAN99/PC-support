import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { api, latinDigits } from "../api";
import { homeFor, useSession } from "../session";
import { ErrorNote, useAction } from "../components/ui";

export function SignIn() {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const { busy, error, run } = useAction();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState(false);

  async function finish() {
    const me = await refresh();
    if (me) navigate(homeFor(me), { replace: true });
  }

  async function onPassword(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      const id = login.trim();
      // An «@» means email, otherwise username (spec §5); both answer the same error when wrong.
      const res = await api<{ twoFactorRedirect?: boolean }>(id.includes("@") ? "/api/auth/sign-in/email" : "/api/auth/sign-in/username",
        { method: "POST", json: id.includes("@") ? { email: id, password } : { username: id, password } });
      if (res?.twoFactorRedirect) setNeedCode(true);
      else await finish();
    });
  }

  async function onCode(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api(backup ? "/api/auth/two-factor/verify-backup-code" : "/api/auth/two-factor/verify-totp",
        { method: "POST", json: { code: latinDigits(code.trim()) } });
      await finish();
    });
  }

  return (
    <main className="narrow">
      <h1>ورود</h1>
      {!needCode ? (
        <form onSubmit={onPassword} className="card">
          <label className="field"><span>ایمیل یا نام کاربری</span>
            <input type="text" dir="ltr" autoComplete="username" required value={login} onChange={(e) => setLogin(e.target.value)} /></label>
          <label className="field"><span>رمز عبور</span>
            <input type="password" dir="ltr" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <ErrorNote error={error} />
          <button className="btn-primary block" disabled={busy}>{busy ? "در حال ورود…" : "ورود"}</button>
          <p className="small row" style={{ justifyContent: "space-between" }}>
            <Link to="/forgot">رمزم را فراموش کرده‌ام</Link>
            <Link to="/signup">ثبت‌نام کارشناس</Link>
          </p>
          <Link to="/customer/signin" className="btn btn-ghost block">ورود مشتری با شمارهٔ موبایل</Link>
        </form>
      ) : (
        <form onSubmit={onCode} className="card">
          <p className="lead">{backup ? "یکی از کدهای پشتیبان را وارد کن." : "کد ۶ رقمی برنامهٔ احراز دومرحله‌ای (Authenticator) را وارد کن."}</p>
          <label className="field"><span>{backup ? "کد پشتیبان" : "کد ۶ رقمی"}</span>
            <input type="text" inputMode={backup ? "text" : "numeric"} dir="ltr" autoComplete="one-time-code" required autoFocus
              value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <ErrorNote error={error} />
          <button className="btn-primary block" disabled={busy}>تأیید</button>
          <p className="small"><button type="button" className="btn-ghost" onClick={() => { setBackup(!backup); setCode(""); }}>
            {backup ? "استفاده از کد برنامه" : "به برنامه دسترسی ندارم؛ کد پشتیبان دارم"}</button></p>
        </form>
      )}
    </main>
  );
}
