import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { api, faDigits, latinDigits } from "../api";
import { useApplication } from "../useApplication";
import { DevMessages, ErrorNote, NoCodeHint, useAction } from "../components/ui";

export function Verify() {
  const { data, error: loadError, reload } = useApplication();
  const emailAct = useAction();
  const phoneAct = useAction();
  const [mobile, setMobile] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [tick, setTick] = useState(0);

  if (loadError) return <main><ErrorNote error={loadError} /></main>;
  if (!data) return <main><p className="muted">در حال بارگذاری…</p></main>;
  if (data.status !== "contact_unverified") return <Navigate to="/apply" replace />;
  const c = data.contact;

  async function resendEmail() {
    await emailAct.run(async () => {
      await api("/api/auth/send-verification-email", { method: "POST", json: { email: c.email, callbackURL: `${location.origin}/verify` } });
      setTick((t) => t + 1);
    });
  }
  async function sendCode(e: FormEvent) {
    e.preventDefault();
    const n = latinDigits(mobile.trim());
    if (!/^09\d{9}$/.test(n)) { phoneAct.setError(new Error("bad")); return; }
    await phoneAct.run(async () => {
      await api("/api/auth/phone-number/send-otp", { humanCheck: true, method: "POST", json: { phoneNumber: n } });
      setSentTo(n); setTick((t) => t + 1);
    });
  }
  async function confirmCode(e: FormEvent) {
    e.preventDefault();
    await phoneAct.run(async () => {
      await api("/api/auth/phone-number/verify", { method: "POST", json: { phoneNumber: sentTo, code: latinDigits(code.trim()), updatePhoneNumber: true } });
      await reload();
    });
  }

  return (
    <main>
      <h1>تأیید ایمیل و موبایل</h1>
      <p className="lead">برای شروع درخواست همکاری، باید هم ایمیل و هم شمارهٔ موبایلت را تأیید کنی. این کار فقط نشان می‌دهد ایمیل و شماره مال خودت است.</p>
      <div className="grid2">
        <section className="card">
          <div className="spread"><h2>ایمیل</h2>{c.emailVerified ? <span className="badge ok">تأیید شد</span> : <span className="badge warn">تأیید نشده</span>}</div>
          <p className="mono">{c.email}</p>
          {!c.emailVerified && <>
            <p className="muted small">روی پیوندی که به ایمیلت فرستاده شده بزن. اگر پیوند را نداری، دوباره بفرست.</p>
            <ErrorNote error={emailAct.error} />
            <button type="button" className="btn-ghost" disabled={emailAct.busy} onClick={resendEmail}>فرستادن دوبارهٔ پیوند</button>
          </>}
        </section>
        <section className="card">
          <div className="spread"><h2>موبایل</h2>{c.phoneNumberVerified ? <span className="badge ok">تأیید شد</span> : <span className="badge warn">تأیید نشده</span>}</div>
          {c.phoneNumberVerified ? <p className="mono">{faDigits(c.phoneNumber ?? "")}</p> : !sentTo ? (
            <form onSubmit={sendCode}>
              <label className="field"><span>شمارهٔ موبایل</span>
                <input type="tel" dir="ltr" inputMode="tel" placeholder="09xxxxxxxxx" required value={mobile} onChange={(e) => setMobile(e.target.value)} /></label>
              {phoneAct.error instanceof Error && phoneAct.error.message === "bad"
                ? <div className="note bad" role="alert">شمارهٔ موبایل را درست وارد کن؛ ۱۱ رقم و با ۰۹ شروع شود.</div>
                : <ErrorNote error={phoneAct.error} />}
              <button className="btn-primary" disabled={phoneAct.busy}>فرستادن کد</button>
            </form>
          ) : (
            <form onSubmit={confirmCode}>
              <p className="muted small">کد ۶ رقمی به <span className="mono">{sentTo}</span> فرستاده شد. کد ۵ دقیقه اعتبار دارد.</p>
              <NoCodeHint />
              <label className="field"><span>کد</span>
                <input type="text" dir="ltr" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} /></label>
              <ErrorNote error={phoneAct.error} />
              <div className="row">
                <button className="btn-primary" disabled={phoneAct.busy}>تأیید شماره</button>
                <button type="button" className="btn-ghost" onClick={() => { setSentTo(null); setCode(""); }}>شمارهٔ دیگر</button>
              </div>
            </form>
          )}
        </section>
      </div>
      <DevMessages phone={sentTo ?? undefined} refreshKey={tick} />
      <button type="button" className="btn-ghost" onClick={() => { void reload(); setTick((t) => t + 1); }}>به‌روزرسانی وضعیت</button>
    </main>
  );
}
