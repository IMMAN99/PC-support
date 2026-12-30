import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { api, ApiError, faDigits } from "../api";
import { errorText } from "../fa";
import { clearSearchKeys, goBack, insideOf, leave, markInside, useSession, type Me } from "../session";
import { CodeInput, ErrorNote, useAction } from "./ui";

export { goBack };

/** «ورود به حساب»: an owner opens this person's account (enter account design). The page leaves out owners and blocked people; the server refuses them too. */
export function EnterAccount({ id, name }: { id: string; name: string }) {
  const { me } = useSession();
  const [open, setOpen] = useState(false);
  if (!me?.isOwner || me.id === id) return null;
  const who = faDigits(name);
  return <>
    <button type="button" className="btn-ghost" aria-label={`ورود به حساب «${who}»`} onClick={() => setOpen(true)}>ورود به حساب</button>
    {open && createPortal(<EnterDialog id={id} who={who} onClose={() => setOpen(false)} />, document.body)}
  </>;
}

function EnterDialog({ id, who, onClose }: { id: string; who: string; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const box = useRef<HTMLFormElement>(null);
  const { busy, error, run } = useAction();
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector("textarea")?.focus();
    return () => before?.focus?.();
  }, []);
  const ready = !busy && reason.trim().length >= 3 && /^\d{6}$/.test(code);
  const enter = () => run(async () => {
    try { await api("/api/auth/inside/enter", { method: "POST", json: { userId: id, reason: reason.trim(), code } }); }
    catch (e) {
      setCode("");   // spent or wrong: the next try needs a new one
      // no clear answer: the server may have opened the account, and then this page must not stay without the bar
      const unsure = !(e instanceof ApiError) || e.status >= 500;
      if (!unsure || !(await api<Me>("/api/me").catch(() => null))?.inside) throw e;
    }
    markInside(id);
    clearSearchKeys();
    onClose();
    leave.to("/");
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); }
    if (e.key === "Tab") {   // keep Tab inside the dialog
      const all = [...box.current!.querySelectorAll<HTMLElement>("textarea, input, button:not(:disabled)")], first = all[0], last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  return (
    <div className="dialog-back" onKeyDown={onKey}>
      <form ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby="enterT" aria-describedby="enterM"
        onSubmit={(e: FormEvent) => { e.preventDefault(); if (ready) void enter(); }}>
        <h2 id="enterT">ورود به حساب «{who}»</h2>
        <p id="enterM">صفحه‌های او را می‌بینی و می‌توانی کارهایش را انجام بدهی. هر کار با نام خودت در گزارش فعالیت ثبت می‌شود و بعد از ۳۰ دقیقه به حساب خودت برمی‌گردی.</p>
        <label className="field"><span>دلیل</span>
          <textarea rows={2} required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="field"><span>کد برنامهٔ کدساز</span>
          <CodeInput label="کد برنامهٔ کدساز" value={code} onChange={setCode} /></div>
        <ErrorNote error={error} />
        <div className="row">
          <button className="btn-primary" disabled={!ready}>ورود به حساب</button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>انصراف</button>
        </div>
      </form>
    </div>
  );
}

/** On top of every page while an owner is inside another account: whose it is, and the way back. */
export function InsideBar() {
  const { me, loading } = useSession();
  const until = me?.inside?.until, lost = !me && !loading && !!insideOf();   // lost: the server didn't say who is here
  const [text, setText] = useState("");   // filled after the first paint, so screen readers hear it once
  const [soon, setSoon] = useState(false);
  const { busy, error, run } = useAction();
  const who = faDigits(me?.name ?? "");
  const failed = error ? (error instanceof ApiError ? errorText(error.code, error.status) : "مشکلی پیش آمد؛ دوباره امتحان کن.") : "";
  useEffect(() => { setText(failed || (lost ? "داخل حساب شخص دیگری هستی" : `داخل حساب «${who}» هستی${soon ? " · کمتر از ۵ دقیقه مانده" : ""}`)); }, [failed, who, lost, soon]);
  useEffect(() => {
    if (!until) return;
    // The server knows whether it is over (this computer's clock may be wrong); a lost answer is asked again at the next look.
    const ask = () => void api("/api/me").catch((e: unknown) => { if (e instanceof ApiError && e.status === 401) return goBack().catch(() => {}); });
    const look = () => { setSoon(Date.now() >= Date.parse(until) - 5 * 60_000); if (Date.now() >= Date.parse(until)) ask(); };
    look();
    const t = setInterval(look, 15_000);
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);   // a timer stands still while the computer sleeps
    window.addEventListener("signed-out", ask);   // ended early: a call was refused (api.ts)
    return () => { clearInterval(t); window.removeEventListener("focus", look); document.removeEventListener("visibilitychange", look); window.removeEventListener("signed-out", ask); };
  }, [until]);
  if (!until && !lost) return null;
  return (
    <section className="inside-bar" aria-label="داخل حساب دیگر">
      <button type="button" className="btn-primary" disabled={busy} onClick={() => void run(goBack)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-arrow="back"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        برگشت به حساب خودم</button>
      <p role="status" title={who}>{text}</p>
    </section>
  );
}
