import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { api, latinDigits } from "../api";
import { homeFor, useSession } from "../session";
import { ErrorNote, useAction } from "../components/ui";
import { EntryLayout } from "../components/Entry";
import { CustomerSignIn } from "./CustomerSignIn";

/** DES-24: customers and staff are two equal tabs of one entry page; the URL follows the tab (/customer/signin, /signin). */
export function SignIn({ tab = "staff" }: { tab?: "customer" | "staff" }) {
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

  const go = (t: "customer" | "staff") => { if (t !== tab) navigate(t === "customer" ? "/customer/signin" : "/signin", { replace: true }); };
  const tabs = (["customer", "staff"] as const).map((t) =>
    <button key={t} type="button" role="tab" id={`tab-${t}`} aria-selected={tab === t} aria-controls="entry-panel" className="entry-tab" onClick={() => go(t)}>
      {t === "customer" ? "مشتری" : "کارشناس و مدیر"}</button>);
  return (
    <EntryLayout>
      <div className="entry-tabs" role="tablist" aria-label="نوع ورود">{tabs}</div>
      <div id="entry-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
      {tab === "customer" ? <CustomerSignIn /> : <><h2>ورود با ایمیل یا نام کاربری</h2>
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
      )}</>}
      </div>
    </EntryLayout>
  );
}
