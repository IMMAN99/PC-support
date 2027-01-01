import { newPath } from "../paths";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { api, ApiError, faDigits, latinDigits } from "../api";
import { homeFor, useSession, type Me } from "../session";
import { CodeInput, ErrorNote, useAction } from "../components/ui";
import { EntryLayout } from "../components/Entry";

type Way = "sms" | "password" | "app" | "backup" | "email";
type Answer = { done: boolean; ways?: Way[]; phone?: string; reset?: "sms" | "app" };

/** The page asked for before signing in, only when it is a page of this portal. */
export function nextPage(next: string | null): string | null {
  if (!next?.startsWith("/")) return null;
  let u: URL;
  try { u = new URL(next, window.location.origin); } catch { return null; }   // "//" is not an address at all
  // "/.//x" becomes "//x", which the browser reads as another site
  return u.origin === window.location.origin && !u.pathname.startsWith("//") && !/^\/(login|signin|customer\/signin)(\/|$)/.test(u.pathname) ? newPath(u.pathname + u.search) ?? u.pathname + u.search : null;
}
const after = (me: Me, next: string | null) => nextPage(next) ?? homeFor(me);

const RESEND_SECONDS = 60;
const TEXT: Record<string, string> = {
  bad: "شمارهٔ موبایل را درست وارد کن؛ ۱۱ رقم و با ۰۹ شروع شود.",
  SIGN_IN_OVER: "زمان ورود تمام شد؛ دوباره شروع کن.",
  WRONG_PASSWORD: "نام یا رمز درست نیست.",
  WRONG_CODE: "کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.",
  TOO_MANY_CODES: "تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.",
};
/** After a reset the same way is no second proof; the server then offers an email code. */
const AFTER_RESET = {
  sms: "رمزت را با پیامک عوض کردی؛ برای این ورود، کد برنامه یا ایمیل لازم است.",
  app: "رمزت را با کد برنامه عوض کردی؛ برای این ورود، کد پیامکی یا ایمیل لازم است.",
};
/** The way the page opens with: the app, else an SMS code (not everybody has a password). */
const firstOf = (ways: Way[]): Way => (["app", "sms"] as const).find((w) => ways.includes(w)) ?? ways[0];

/** One login for everybody (claude/Poshtiban_PC_One_Account_Login_Design.md §4): a name, then one proof after the other. The server says what is asked next. */
export function Login() {
  const { me, loading, refresh, signOut } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next"), joining = nextPage(next)?.split("?")[0] === "/dashboard/apply";
  const { busy, error, run, setError } = useAction();
  const [name, setName] = useState("");
  const [ways, setWays] = useState<Way[]>([]);   // empty: the name is asked
  const [way, setWay] = useState<Way>("password");
  const [phone, setPhone] = useState("");
  const [value, setValue] = useState("");
  const [sent, setSent] = useState<Way | null>(null);   // where the last code went
  const [reset, setReset] = useState<Answer["reset"]>();
  const [second, setSecond] = useState(false);
  const [wait, setWait] = useState(0);
  const [again, setAgain] = useState(false);   // back at the name: focus goes there, but never on the first load
  const more = !!me?.more, asked = useRef(false);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setInterval(() => setWait((w) => Math.max(0, w - 1)), 1000);
    return () => clearInterval(t);
  }, [wait > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  // signed in, but with one proof missing (the website's SMS code): go on from there
  useEffect(() => {
    if (!more || me?.setup || asked.current) return;
    asked.current = true;
    void step(async () => arrive(await api<Answer>("/api/auth/login/start", { method: "POST", json: {} }), true));
  }, [more]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Runs one call; a sign-in that ran out starts again with the same name. */
  const step = (fn: () => Promise<void>) => run(async () => {
    try { await fn(); }
    catch (e) {
      if (e instanceof ApiError && e.code === "SIGN_IN_OVER") {
        setWays([]); setValue(""); setAgain(true);
        if (more) await signOut();   // its session is gone too
      }
      if (e instanceof ApiError && e.code.startsWith("WRONG_")) setValue("");
      throw e;
    }
  });
  async function arrive(a: Answer, isSecond: boolean) {
    if (a.done) {
      const m = await refresh();
      if (m) navigate(m.setup ? "/setup" : after(m, next), { replace: true });
      return;
    }
    const list = a.ways ?? [], w = firstOf(list);
    setWays(list); setSecond(isSecond); setReset(a.reset); setSent(null); setWait(0); setValue(""); setWay(w);
    if (a.phone) setPhone(a.phone);
    if (w === "sms" || w === "email") await send(w);
  }
  async function send(w: Way) {
    setSent(w);   // also when it fails: the person then decides, no second try by itself
    await api("/api/auth/login/send", { humanCheck: true, method: "POST", json: { way: w } });
    setWait(RESEND_SECONDS); setValue("");
  }
  async function onName(e: FormEvent) {
    e.preventDefault();
    const n = latinDigits(name.trim());
    if (/^[+\d][\d\s-]*$/.test(n) && !/^09\d{9}$/.test(n)) { setError(new Error("bad")); return; }
    setPhone(n);
    await step(async () => arrive(await api<Answer>("/api/auth/login/start", { method: "POST", json: { name: n } }), false));
  }
  async function onProof(e: FormEvent) {
    e.preventDefault();
    await step(async () => arrive(await api<Answer>("/api/auth/login/prove", { method: "POST", json: { way, value: way === "password" ? value : latinDigits(value.trim()) } }), true));
  }
  function choose(w: Way) {
    setWay(w); setValue(""); setError(null);
    if ((w === "sms" || w === "email") && sent !== w) { setWait(0); void step(() => send(w)); }
  }
  async function other() {
    setWays([]); setName(""); setAgain(true); setValue(""); setError(null); setWait(0);
    if (more) await signOut();
  }

  if (loading) return null;
  if (me && !me.more) return <Navigate to={after(me, next)} replace />;
  if (me?.setup) return <Navigate to="/setup" replace />;

  const code = error instanceof ApiError ? error.code : error instanceof Error ? error.message : "";
  const note = TEXT[code] ? <div className="note bad" role="alert">{TEXT[code]}</div> : <ErrorNote error={error} />;
  const link = (w: Way, text: string) => ways.includes(w) && way !== w && <button key={w} type="button" className="btn-ghost" disabled={busy} onClick={() => choose(w)}>{text}</button>;
  return (
    <EntryLayout>
      <h2>ورود</h2>
      {params.has("over") && ways.length === 0 && <p className="note" role="status">زمانت تمام شد؛ دوباره وارد شو.</p>}
      {more && ways.length > 0 && <p className="lead">برای باز کردن این بخش، یک بار دیگر هویتت را تأیید کن.</p>}
      {joining && ways.length === 0 && <p className="lead">برای درخواست همکاری، اول با شمارهٔ موبایلت وارد شو. اگر حساب نداری، همین‌جا ساخته می‌شود.</p>}
      {ways.length === 0 ? (more && !error ? <p className="muted">در حال بارگذاری…</p> : (
        <form onSubmit={onName} className="card">
          <label className="field"><span>شمارهٔ موبایل، نام کاربری یا ایمیل</span>
            <input type="text" dir="ltr" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={254} autoFocus={again} value={name} onChange={(e) => setName(e.target.value)} /></label>
          {note}
          <button className="btn-primary block" disabled={busy}>ادامه</button>
          {!joining && <p className="small"><Link to="/dashboard/apply">همکاری با ما</Link></p>}
        </form>
      )) : (
        <form key={way} onSubmit={onProof} className="card">
          {reset && <p className="note">{AFTER_RESET[reset]}</p>}
          {way === "password" && <>
            {/* for the browser's password manager: which account this password belongs to */}
            <input type="text" name="username" autoComplete="username" value={name} readOnly hidden />
            <label className="field"><span>رمز عبور</span>
              <input type="password" dir="ltr" autoComplete="current-password" required maxLength={256} autoFocus value={value} onChange={(e) => setValue(e.target.value)} /></label>
          </>}
          {way === "sms" && <>
            <p className="lead">کد ۶ رقمی را که به شماره‌ات پیامک شد بنویس.</p>
            {wait > 0 && <p className="small">کد به <span className="mono">{phone.includes("*") ? phone.replace("***", "•••") : `${phone.slice(0, 4)}•••${phone.slice(7)}`}</span> فرستاده شد.</p>}
          </>}
          {way === "app" && <p className="lead">کد ۶ رقمی برنامهٔ کدساز (Authenticator) را بنویس.</p>}
          {way === "email" && <p className="lead">کد ۶ رقمی را که به ایمیلت فرستاده شد بنویس.</p>}
          {(way === "sms" || way === "app" || way === "email") && <CodeInput value={value} onChange={setValue} autoFocus />}
          {way === "backup" && <label className="field"><span>کد پشتیبان</span>
            <input type="text" dir="ltr" autoComplete="off" spellCheck={false} required maxLength={64} autoFocus value={value} onChange={(e) => setValue(e.target.value)} /></label>}
          {note}
          <button className="btn-primary block" disabled={busy || ((way === "sms" || way === "app" || way === "email") && value.length < 6)}>{way === "password" ? "ورود" : "تأیید"}</button>
          <div className="row">
            {(way === "sms" || way === "email") && <button type="button" className="btn-ghost" disabled={busy || wait > 0} onClick={() => void step(() => send(way))}>
              {wait > 0 ? `ارسال دوباره (${faDigits(wait)} ثانیه)` : "ارسال دوباره"}</button>}
            {link("password", "با رمز وارد می‌شوم")}
            {link("app", "کد برنامه را می‌نویسم")}
            {link("sms", second ? "کد را پیامک کن" : "با کد پیامکی وارد می‌شوم")}
            {link("email", "کد را ایمیل کن")}
            {link("backup", "کد پشتیبان دارم")}
            <button type="button" className="btn-ghost" onClick={() => void other()}>نام دیگری</button>
          </div>
          {way === "password" && <p className="small"><Link to="/recover" state={{ name }}>رمزم را فراموش کرده‌ام</Link></p>}
        </form>
      )}
    </EntryLayout>
  );
}
