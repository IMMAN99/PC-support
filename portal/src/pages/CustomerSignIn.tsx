import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, ApiError, faDigits, latinDigits } from "../api";
import { homeFor, useSession, type Me } from "../session";

/** Where a customer goes after signing in: back to the customer page they asked for, else home. Only same-site /customer/ paths. */
export function afterSignIn(me: Me, next: string | null): string {
  return me.role === "customer" && next && /^\/customer\/[^/\\]/.test(next) ? next : homeFor(me);
}
import { CodeInput, ErrorNote, useAction } from "../components/ui";

const WRONG = "کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.";
const TOO_MANY = "تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.";

const RESEND_SECONDS = 60;
const mask = (n: string) => `${n.slice(0, 4)}•••${n.slice(7)}`;

/** Customer sign-in by SMS code (Part B), the customer tab of the entry page. The code is never shown here: in development it is read on the admin page. */
export function CustomerSignIn() {
  const { refresh } = useSession();
  const navigate = useNavigate();
  const { busy, error, run, setError } = useAction();
  const [mobile, setMobile] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [wait, setWait] = useState(0);   // DES-26: seconds until the code can be sent again
  useEffect(() => {
    if (wait <= 0) return;
    const t = setInterval(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearInterval(t);
  }, [wait > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  async function sendCode(e: FormEvent) {
    e.preventDefault();
    const n = latinDigits(mobile.trim());
    if (!/^09\d{9}$/.test(n)) { setError(new Error("bad")); return; }
    await run(async () => {
      await api("/api/auth/phone-number/send-otp", { humanCheck: true, method: "POST", json: { phoneNumber: n } });
      setSentTo(n); setWait(RESEND_SECONDS); setCode("");
    });
  }
  async function resend() {
    await run(async () => {
      await api("/api/auth/phone-number/send-otp", { humanCheck: true, method: "POST", json: { phoneNumber: sentTo } });
      setWait(RESEND_SECONDS); setCode("");
    });
  }
  async function signIn(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api("/api/auth/phone-number/verify", { method: "POST", json: { phoneNumber: sentTo, code } });
      const me = await refresh();
      if (me) navigate(afterSignIn(me, new URLSearchParams(window.location.search).get("next")), { replace: true });
    });
  }

  // Wrong, expired and staff numbers get one answer (spec §9); 403 = too many tries on this code.
  const status = error instanceof ApiError ? error.status : 0;
  const message = error instanceof Error && error.message === "bad" ? "شمارهٔ موبایل را درست وارد کن؛ ۱۱ رقم و با ۰۹ شروع شود."
    : status === 429 || status === 403 ? TOO_MANY : sentTo && status >= 400 && status < 500 ? WRONG : null;

  return (
    <>
      <h2>ورود با شمارهٔ موبایل</h2>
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
          <p className="small">کد به <span className="mono">{mask(sentTo)}</span> فرستاده شد.</p>
          <CodeInput value={code} onChange={setCode} autoFocus />
          {message ? <div className="note bad" role="alert">{message}</div> : <ErrorNote error={error} />}
          <div className="row">
            <button className="btn-primary" disabled={busy || code.length < 6}>ورود</button>
            <button type="button" className="btn-ghost" disabled={busy || wait > 0} onClick={() => void resend()}>
              {wait > 0 ? `ارسال دوباره (${faDigits(wait)} ثانیه)` : "ارسال دوباره"}</button>
            <button type="button" className="btn-ghost" onClick={() => { setSentTo(null); setCode(""); setError(null); setWait(0); }}>شمارهٔ دیگر</button>
          </div>
        </form>
      )}
    </>
  );
}
