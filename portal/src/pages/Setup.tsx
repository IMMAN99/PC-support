import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { Navigate, useNavigate } from "react-router";
import { createPortal } from "react-dom";
import QRCode from "qrcode";
import { api, faDigits, latinDigits } from "../api";
import { homeFor, useSession } from "../session";
import { FreshError as ErrorNote } from "../components/FreshError";
import { Card, useAction } from "../components/ui";
import { MobileSection } from "../components/Security";

const STEPS = ["اسکن", "کدهای پشتیبان", "تأیید"];
const QR_ALT = "کد QR برای افزودن حساب به برنامهٔ Authenticator";

/** Copy button: «کپی شد» for a moment; if the clipboard is refused, select the text instead (no error shown). */
function CopyButton({ text, label, selectRef }: { text: string; label: string; selectRef?: React.RefObject<HTMLElement | null> }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400); }
    catch { const el = selectRef?.current; if (el) window.getSelection()?.selectAllChildren(el); }
  }
  return <button type="button" className="btn-ghost" onClick={copy}>{done ? "کپی شد" : label}</button>;
}

/** A worker's second way to sign in: the mobile number or an app. With neither, the password opens only this page (the server enforces the same rule). */
export function Setup() {
  const { me, loading } = useSession();
  const [app, setApp] = useState(false);
  const needed = useRef(false);
  const navigate = useNavigate();
  if (loading) return <main><p className="muted">در حال بارگذاری…</p></main>;
  if (me?.setup) needed.current = true;
  if (!me || (me.more && !me.setup)) return <Navigate to="/login?next=%2Fsetup" replace />;
  // asked for on «ورود و امنیت», it leads back there; a worker who had to do it goes on to work
  const after = needed.current ? homeFor(me) : me.role === "customer" ? "/customer/info" : me.role === "admin" ? "/admin/account" : "/technician/account";
  if ((needed.current && !me.setup) || me.twoFactorEnabled || me.hasPassword === false) return <Navigate to={after} replace />;
  const number = me.setup && !me.phoneNumber;   // an owner with a number still needs the app
  if (!number || app) return <AppSetup back={number ? { text: "به‌جایش شمارهٔ موبایلم را تأیید می‌کنم", go: () => setApp(false) } : me.setup ? undefined : { text: "انصراف", go: () => navigate(after) }} />;
  return (
    <main className="narrow">
      <h1>یک راه دوم برای ورود بساز</h1>
      <p className="lead">برای بخش‌های کاری، رمز به‌تنهایی کافی نیست. شمارهٔ موبایلت را تأیید کن یا برنامهٔ کدساز را فعال کن.</p>
      <Card title="موبایل" icon="phone"><MobileSection open quiet onOpen={() => {}} /></Card>
      <button type="button" className="btn-ghost" onClick={() => setApp(true)}>برنامهٔ کدساز را فعال می‌کنم</button>
    </main>
  );
}

function AppSetup({ back }: { back?: { text: string; go: () => void } }) {
  const { refresh } = useSession();
  const act = useAction();
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<{ totpURI: string; backupCodes: string[] } | null>(null);
  const [qr, setQr] = useState(""), [qrBig, setQrBig] = useState("");
  const [step, setStep] = useState(1);
  const [saved, setSaved] = useState(false);
  const [full, setFull] = useState(false);
  const [digits, setDigits] = useState<string[]>(Array(6).fill(""));
  const fsBtn = useRef<HTMLButtonElement>(null), closeBtn = useRef<HTMLButtonElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const keyEl = useRef<HTMLElement>(null), codesEl = useRef<HTMLUListElement>(null), box = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (!setup) return;
    Promise.all([QRCode.toDataURL(setup.totpURI, { margin: 1, width: 240 }), QRCode.toDataURL(setup.totpURI, { margin: 2, width: 1024 })])
      .then(([a, b]) => { setQr(a); setQrBig(b); }).catch(() => { setQr(""); setQrBig(""); });
  }, [setup]);
  useEffect(() => {
    if (!full) return;
    closeBtn.current?.focus();
    // everything else on the page (header, nav, main) is inert while the full-screen view is open
    const dlg = closeBtn.current?.closest('[role="dialog"]');
    const hidden = [...document.body.children].filter((el) => !el.contains(dlg ?? null) && !el.hasAttribute("inert"));
    hidden.forEach((el) => el.setAttribute("inert", ""));
    return () => { hidden.forEach((el) => el.removeAttribute("inert")); fsBtn.current?.focus(); };
  }, [full]);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") closeFull(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [full]);
  useEffect(() => { act.setError(null); if (step > 1) heading.current?.focus(); }, [step]);   // an old error must not come back on another step
  const secret = setup ? new URL(setup.totpURI).searchParams.get("secret") ?? "" : "";

  function closeFull() { setFull(false); }   // focus returns in the effect cleanup, once the page is no longer inert
  function fill(from: number, raw: string) {
    const d = latinDigits(raw).replace(/\D/g, "");
    if (!d) return;
    const start = d.length >= 6 ? 0 : from, next = [...digits];
    for (let k = 0; k < d.length && start + k < 6; k++) next[start + k] = d[k];
    setDigits(next);
    box.current[Math.min(start + d.length, 5)]?.focus();
  }
  function onKey(i: number, e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !digits[i] && i > 0) box.current[i - 1]?.focus();
  }
  async function start(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => setSetup(await api("/api/auth/two-factor/enable", { method: "POST", json: { password } })));
  }
  async function confirm(e: FormEvent) {
    e.preventDefault();
    await act.run(async () => {
      await api("/api/auth/two-factor/verify-totp", { method: "POST", json: { code: digits.join("") } });
      await refresh();   // Setup leads on: the app is on now
    });
  }

  return (
    <>
      <main className="narrow">
        <h1>برنامهٔ کدساز</h1>
        <p className="lead">یک برنامهٔ Authenticator مثل Google Authenticator، Microsoft Authenticator یا Aegis لازم داری. از این به بعد موقع ورود، بعد از رمز، کد آن را می‌نویسی.</p>
        {!setup ? (
          <form onSubmit={start} className="card">
            <label className="field"><span>برای شروع، رمز عبورت را دوباره وارد کن</span>
              <input type="password" dir="ltr" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <ErrorNote error={act.error} />
            <button className="btn-primary block" disabled={act.busy}>ادامه</button>
            {back && <button type="button" className="btn-ghost block mt-14" onClick={back.go}>{back.text}</button>}
          </form>
        ) : (
          <div className="card totp">
            <ol className="tsteps" aria-label="قدم‌ها">
              {STEPS.map((t, i) => (
                <li key={t} className={i + 1 < step ? "done" : ""} aria-current={i + 1 === step ? "step" : undefined}><b>{faDigits(i + 1)}</b>{t}</li>
              ))}
            </ol>
            {step === 1 && <>
              <h2 ref={heading} tabIndex={-1}>این کد را با برنامهٔ Authenticator اسکن کن</h2>
              <div className="qrbox">
                {qr && <img className="qr" src={qr} alt={QR_ALT} />}
                <button type="button" className="btn-ghost" ref={fsBtn} onClick={() => setFull(true)}>تمام‌صفحه</button>
              </div>
              <p className="small muted tc">اسکن نشد؟ کلید را دستی وارد کن (زمان‌محور)</p>
              <div className="keyrow">
                <code className="mono key" ref={keyEl}>{secret.replace(/(.{4})(?=.)/g, "$1 ")}</code>
                <CopyButton text={secret} label="کپی" selectRef={keyEl} />
              </div>
              <button type="button" className="btn-primary block" onClick={() => setStep(2)}>ادامه</button>
            </>}
            {step === 2 && <>
              <h2 ref={heading} tabIndex={-1}>کدهای پشتیبان را جای امن نگه دار</h2>
              <p className="warn">با هر کدام فقط یک بار می‌توانی وارد شوی. این کدها دوباره نشان داده نمی‌شوند.</p>
              <ul className="codes" ref={codesEl}>{setup.backupCodes.map((c) => <li key={c} className="mono">{c}</li>)}</ul>
              <div className="tc"><CopyButton text={setup.backupCodes.join("\n")} label="کپی همهٔ کدها" selectRef={codesEl} /></div>
              <label className="check"><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /><span>کدها را جای امن ذخیره کردم</span></label>
              <div className="nav">
                <button type="button" className="btn-ghost" onClick={() => setStep(1)}>قبلی</button>
                <button type="button" className="btn-primary" disabled={!saved} onClick={() => setStep(3)}>ادامه</button>
              </div>
            </>}
            {step === 3 && <form onSubmit={confirm}>
              <h2 ref={heading} tabIndex={-1}>کد ۶ رقمی برنامه را وارد کن</h2>
              <div className="otp" role="group" aria-label="کد ۶ رقمی">
                {digits.map((d, i) => (
                  <input key={i} ref={(el) => { box.current[i] = el; }} type="text" dir="ltr" inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"}
                    aria-label={`رقم ${faDigits(i + 1)} از ۶`} value={d}
                    onChange={(e) => { if (e.target.value === "") setDigits(digits.map((x, k) => (k === i ? "" : x))); else fill(i, e.target.value.length >= 6 ? e.target.value : e.target.value.slice(-1)); }}   // one typed character replaces this box only; a longer value is an autofill
                    onKeyDown={(e) => onKey(i, e)} onFocus={(e) => e.target.select()}
                    onPaste={(e: ClipboardEvent<HTMLInputElement>) => { e.preventDefault(); fill(i, e.clipboardData.getData("text")); }} />
                ))}
              </div>
              <ErrorNote error={act.error} />
              <div className="nav">
                <button type="button" className="btn-ghost" onClick={() => setStep(2)}>قبلی</button>
                <button className="btn-primary" disabled={act.busy || digits.join("").length < 6}>فعال کردن</button>
              </div>
              <p className="muted small tc">کد هر ۳۰ ثانیه عوض می‌شود.</p>
            </form>}
          </div>
        )}
      </main>
      {full && createPortal(
        <div className="qr-full" role="dialog" aria-modal="true" aria-label="کد QR تمام‌صفحه">
          <button type="button" className="qr-full-x" ref={closeBtn} onClick={closeFull}>بستن</button>
          <img className="qr-big" src={qrBig || qr} alt={QR_ALT} />
          <p>با دوربین برنامهٔ Authenticator این کد را اسکن کن</p>
        </div>,
        document.body)}
    </>
  );
}
