import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import QRCode from "qrcode";
import { api, latinDigits } from "../api";
import { homeFor, useSession } from "../session";
import { ErrorNote, useAction } from "../components/ui";

/** First admin sign-in: switch on TOTP before any admin page opens (the server enforces the same rule). */
export function AdminTotp() {
  const { me, refresh } = useSession();
  const navigate = useNavigate();
  const act = useAction();
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ totpURI: string; backupCodes: string[] } | null>(null);
  const [qr, setQr] = useState("");
  const [code, setCode] = useState("");

  useEffect(() => { if (me?.twoFactorEnabled) navigate(homeFor(me), { replace: true }); }, [me, navigate]);
  useEffect(() => { if (setup) QRCode.toDataURL(setup.totpURI, { margin: 1, width: 200 }).then(setQr).catch(() => setQr("")); }, [setup]);
  const secret = setup ? new URL(setup.totpURI).searchParams.get("secret") ?? "" : "";

  async function start(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => setSetup(await api("/api/auth/two-factor/enable", { method: "POST", json: { password } })));
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => {
      await api("/api/auth/two-factor/verify-totp", { method: "POST", json: { code: latinDigits(code.trim()) } });
      const m = await refresh();
      if (m) navigate(homeFor(m), { replace: true });
    });
  }

  return (
    <main className="narrow">
      <h1>ورود دومرحله‌ای مدیر</h1>
      <p className="lead">صفحه‌های مدیر فقط بعد از فعال کردن ورود دومرحله‌ای (TOTP) باز می‌شوند. یک برنامهٔ Authenticator مثل Google Authenticator، Microsoft Authenticator یا Aegis لازم داری.</p>
      {!setup ? (
        <form onSubmit={start} className="card">
          <label className="field"><span>برای شروع، رمز عبورت را دوباره وارد کن</span>
            <input type="password" dir="ltr" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <ErrorNote error={act.error} />
          <button className="btn-primary block" disabled={act.busy}>ادامه</button>
        </form>
      ) : (
        <form onSubmit={confirm} className="card">
          <h2>۱. این کد را در برنامه اسکن کن</h2>
          {qr && <img className="qr" src={qr} alt="کد QR برای افزودن حساب به برنامهٔ Authenticator" />}
          <p className="small">یا کلید را دستی وارد کن (حالت زمان‌محور): <span className="mono">{secret}</span></p>
          <h2>۲. کدهای پشتیبان را جای امن نگه دار</h2>
          <p className="muted small">اگر به گوشی‌ات دسترسی نداشتی، با هر کدام از این کدها یک بار می‌توانی وارد شوی.</p>
          <p className="mono small">{setup.backupCodes.join("  ")}</p>
          <h2>۳. کد ۶ رقمی برنامه را وارد کن</h2>
          <label className="field"><span className="sr-only">کد ۶ رقمی</span>
            <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
          <ErrorNote error={act.error} />
          <button className="btn-primary block" disabled={act.busy}>فعال کردن</button>
        </form>
      )}
    </main>
  );
}
