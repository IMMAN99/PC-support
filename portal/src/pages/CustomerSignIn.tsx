import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, latinDigits } from "../api";
import { homeFor, useSession } from "../session";
import { ErrorNote, useAction } from "../components/ui";

const WRONG = "کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.";
const TOO_MANY = "تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.";

/** Customer sign-in by SMS code (Part B). The code is never shown here: in development it is read on the admin page. */
export function CustomerSignIn() {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const { busy, error, run, setError } = useAction();
  const [mobile, setMobile] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");

  async function sendCode(e: FormEvent) {
    e.preventDefault();
    const n = latinDigits(mobile.trim());
    if (!/^09\d{9}$/.test(n)) { setError(new Error("bad")); return; }
    await run(async () => {
      await api("/api/auth/phone-number/send-otp", { method: "POST", json: { phoneNumber: n } });
      setSentTo(n);
    });
  }
  async function signIn(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api("/api/auth/phone-number/verify", { method: "POST", json: { phoneNumber: sentTo, code: latinDigits(code.trim()) } });
      const me = await refresh();
      if (me) navigate(homeFor(me), { replace: true });
    });
  }

  // Wrong, expired and staff numbers get one answer (spec §9); 403 = too many tries on this code.
  const status = error instanceof ApiError ? error.status : 0;
  const message = error instanceof Error && error.message === "bad" ? "شمارهٔ موبایل را درست وارد کن؛ ۱۱ رقم و با ۰۹ شروع شود."
    : status === 429 || status === 403 ? TOO_MANY : sentTo && status >= 400 && status < 500 ? WRONG : null;

  return (
    <main className="narrow">
      <h1>ورود مشتری با شمارهٔ موبایل</h1>
      {!sentTo ? (
        <form onSubmit={sendCode} className="card">
          <label className="field"><span>شمارهٔ موبایل</span>
            <input type="tel" dir="ltr" inputMode="tel" autoComplete="tel" placeholder="09xxxxxxxxx" required value={mobile} onChange={(e) => setMobile(e.target.value)} /></label>
          {message ? <div className="note bad" role="alert">{message}</div> : <ErrorNote error={error} />}
          <button className="btn-primary block" disabled={busy}>فرستادن کد</button>
        </form>
      ) : (
        <form onSubmit={signIn} className="card">
          <p className="lead">کد ۶ رقمی را که به شماره‌ات پیامک شد بنویس.</p>
          <label className="field"><span>کد</span>
            <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} /></label>
          {message ? <div className="note bad" role="alert">{message}</div> : <ErrorNote error={error} />}
          <div className="row">
            <button className="btn-primary" disabled={busy}>ورود</button>
            <button type="button" className="btn-ghost" onClick={() => { setSentTo(null); setCode(""); setError(null); }}>شمارهٔ دیگر</button>
          </div>
        </form>
      )}
    </main>
  );
}
