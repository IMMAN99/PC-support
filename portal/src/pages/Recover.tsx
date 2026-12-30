import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router";
import { api, ApiError, faDigits, latinDigits } from "../api";
import { CodeInput, ErrorNote, useAction } from "../components/ui";
import { EntryLayout } from "../components/Entry";
import { useSession } from "../session";

type Way = "sms" | "email" | "app" | "person";
type Answer = { done?: boolean; ways?: Way[] };
const RESEND_SECONDS = 60;
const ASK: Record<Way, string> = { sms: "پیامک به شمارهٔ حسابم", email: "ایمیل حسابم", app: "برنامهٔ کدساز", person: "کد حضوری دارم" };
/** The server says the same for every name, so the wording can't promise that a code went out. */
const LEAD: Record<Way, string> = {
  sms: "اگر این حساب شمارهٔ تأییدشده داشته باشد، کد ۶ رقمی به آن پیامک شد.", email: "اگر این حساب ایمیل داشته باشد، کد ۶ رقمی به آن فرستاده شد.",
  app: "کد ۶ رقمی برنامهٔ کدساز (Authenticator) را بنویس.", person: "کد ۸ رقمی را که مدیر حضوری به تو داد بنویس.",
};
const TEXT: Record<string, string> = {
  bad: "شمارهٔ موبایل را درست وارد کن؛ ۱۱ رقم و با ۰۹ شروع شود.",
  mismatch: "رمز جدید و تکرارش یکی نیستند.",
  RESET_OVER: "زمان این کار تمام شد؛ دوباره شروع کن.",
  WRONG_CODE: "کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.",
  TOO_MANY_CODES: "تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.",
  NO_SECOND_WAY: "با این راه، برای ورود بعدی راه دومی نمی‌ماند. راه دیگری را انتخاب کن یا حضوری پیش مدیر برو.",
};

/** Forgotten password (claude/Poshtiban_PC_One_Account_Login_Design.md §5): a name, a code from one of the ways, the new password. */
export function Recover() {
  const { refresh } = useSession();
  const typed = (useLocation().state as { name?: string } | null)?.name ?? "";   // from the login page
  const { busy, error, run, setError } = useAction();
  const [step, setStep] = useState<"name" | "way" | "code" | "password" | "done">("name");
  const [name, setName] = useState(typed), [ways, setWays] = useState<Way[]>([]), [way, setWay] = useState<Way>("sms");
  const [value, setValue] = useState(""), [second, setSecond] = useState(false), [wait, setWait] = useState(0);
  const [last, setLast] = useState<Way | null>(null), [again, setAgain] = useState(false);   // where the last code went; back at the name after a try ran out
  const [f, setF] = useState({ next: "", repeat: "" });

  useEffect(() => {
    if (wait <= 0) return;
    const t = setInterval(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearInterval(t);
  }, [wait > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const post = <T,>(path: string, json: object, humanCheck = false) => api<T>(`/api/auth/reset/${path}`, { method: "POST", json, humanCheck });
  /** Runs one call; a try that ran out starts again with the same name. */
  const go = (fn: () => Promise<void>) => run(async () => {
    try { await fn(); }
    catch (e) {
      if (e instanceof ApiError && e.code === "RESET_OVER") { setStep("name"); setSecond(false); setLast(null); setAgain(true); }
      if (e instanceof ApiError && e.code === "NO_SECOND_WAY") setStep("way");
      if (e instanceof ApiError && e.code === "WRONG_CODE") setValue("");
      throw e;
    }
  });
  function onName(e: FormEvent) {
    e.preventDefault();
    const n = latinDigits(name.trim());
    if (/^[+\d][\d\s-]*$/.test(n) && !/^09\d{9}$/.test(n)) { setError(new Error("bad")); return; }
    void go(async () => { setWays((await post<Answer>("start", { name: n })).ways ?? []); setSecond(false); setLast(null); setStep("way"); });
  }
  const send = async (w: Way) => { await post("send", { way: w }, true); setLast(w); setWait(RESEND_SECONDS); };
  const choose = (w: Way) => void go(async () => {
    setValue("");
    if ((w === "sms" || w === "email") && !(w === last && wait > 0)) await send(w);   // the code that is on its way still works
    setWay(w); setStep("code");
  });
  function onCode(e: FormEvent) {
    e.preventDefault();
    void go(async () => {
      const a = await post<Answer>("prove", { way, value: latinDigits(value.trim()) });
      setValue("");
      if (a.done) setStep("password");
      else { setWays(a.ways ?? []); setSecond(true); setStep("way"); }
    });
  }
  function onPassword(e: FormEvent) {
    e.preventDefault();
    if (f.next !== f.repeat) { setError(new Error("mismatch")); return; }
    void go(async () => { await post("finish", { password: f.next }); await refresh(); setStep("done"); });   // this browser's own sign-in ended too
  }

  const code = error instanceof ApiError ? error.code : error instanceof Error ? error.message : "";
  const note = TEXT[code] ? <div className="note bad" role="alert">{TEXT[code]}</div> : <ErrorNote error={error} />;
  return (
    <EntryLayout>
      <h2>فراموشی رمز عبور</h2>
      {step === "name" && <form onSubmit={onName} className="card">
        <label className="field"><span>شمارهٔ موبایل، نام کاربری یا ایمیل</span>
          <input type="text" dir="ltr" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={254} autoFocus={again} value={name} onChange={(e) => setName(e.target.value)} /></label>
        {note}
        <button className="btn-primary block" disabled={busy}>ادامه</button>
      </form>}
      {step === "way" && <div className="card">
        <p className="lead">{second ? "کد درست بود. برای این حساب یک کد دیگر هم لازم است." : "کد را از کجا بگیریم؟"}</p>
        {note}
        {ways.map((w, i) => <button key={w} type="button" className="btn-ghost block mt-10" autoFocus={i === 0} disabled={busy} onClick={() => choose(w)}>{ASK[w]}</button>)}
        {!second && <>
          <p className="muted small mt-16">هیچ‌کدام را نداری؟ حضوری پیش مدیر برو تا یک کد یک‌بارمصرف بگیری. این راه برای کارشناس‌ها و کارمندهاست و فقط رمز را تازه می‌کند؛ برای ورود، کد پیامکی یا کد برنامه هم لازم است.</p>
          <button type="button" className="btn-ghost block" disabled={busy} onClick={() => choose("person")}>{ASK.person}</button>
        </>}
      </div>}
      {step === "code" && <form key={way} onSubmit={onCode} className="card">
        <p className="lead">{LEAD[way]}</p>
        {(way === "sms" || way === "email") && <p className="muted small">اگر کدی نرسید، راه دیگری را انتخاب کن. کد ۵ دقیقه اعتبار دارد.</p>}
        {way === "person" ? <label className="field"><span>کد حضوری</span>
          <input type="text" dir="ltr" inputMode="numeric" autoComplete="off" required maxLength={8} autoFocus value={value} onChange={(e) => setValue(e.target.value)} /></label>
          : <CodeInput value={value} onChange={setValue} autoFocus />}
        {note}
        <button className="btn-primary block" disabled={busy || value.trim().length < (way === "person" ? 8 : 6)}>تأیید</button>
        <div className="row">
          {(way === "sms" || way === "email") && <button type="button" className="btn-ghost" disabled={busy || wait > 0} onClick={() => void go(() => send(way))}>
            {wait > 0 ? `ارسال دوباره (${faDigits(wait)} ثانیه)` : "ارسال دوباره"}</button>}
          <button type="button" className="btn-ghost" onClick={() => { setError(null); setValue(""); setStep("way"); }}>راه دیگر</button>
        </div>
      </form>}
      {step === "password" && <form onSubmit={onPassword} className="card">
        <input type="text" name="username" autoComplete="username" value={name} readOnly hidden />
        <label className="field"><span>رمز جدید</span>
          <input type="password" dir="ltr" autoComplete="new-password" required minLength={12} maxLength={128} autoFocus value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></label>
        <label className="field"><span>تکرار رمز جدید</span>
          <input type="password" dir="ltr" autoComplete="new-password" required minLength={12} maxLength={128} value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} /></label>
        <p className="muted small">حداقل ۱۲ حرف. بعد از تغییر رمز، از همهٔ دستگاه‌ها خارج می‌شوی.</p>
        {note}
        <button className="btn-primary block" disabled={busy}>ذخیرهٔ رمز</button>
      </form>}
      {step === "done" ? <div className="note ok" role="status" tabIndex={-1} ref={(el) => el?.focus()}>رمزت عوض شد. <Link to="/login">وارد شو</Link></div>
        : <p className="small"><Link to="/login">بازگشت به ورود</Link></p>}
    </EntryLayout>
  );
}
