import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { onOwnerSkip, type SkipAnswer } from "../api";
import { policyText } from "../fa";
import { CodeInput } from "./ui";

interface Ask { rules: string[]; wrongCode: boolean; resolve: (a: SkipAnswer | null) => void }

/** Mounted once: when the server refuses an owner by a safety rule, api() asks here for the reason and an app code and sends the action again (one account design §3). */
export function OwnerSkipDialog() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => onOwnerSkip((rules, wrongCode) => new Promise((resolve) => {
    if (!wrongCode) setReason("");   // a wrong code keeps what was written
    setCode("");
    setAsk((before) => { before?.resolve(null); return { rules, wrongCode, resolve }; });   // a second refusal ends the one still open
  })), []);
  const open = !!ask;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    box.current?.querySelector("textarea")?.focus();
    return () => before?.focus?.();
  }, [open]);
  if (!ask) return null;
  const close = (a: SkipAnswer | null) => { setAsk(null); ask.resolve(a); };
  const ready = reason.trim().length >= 3 && /^\d{6}$/.test(code);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); close(null); }
    if (e.key === "Tab") {   // keep Tab inside the dialog
      const all = [...box.current!.querySelectorAll<HTMLElement>("textarea, input, button:not(:disabled)")], first = all[0], last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  return (
    <div className="dialog-back" onKeyDown={onKey}>
      <form ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby="skipT" aria-describedby="skipM"
        onSubmit={(e: FormEvent) => { e.preventDefault(); if (ready) close({ reason: reason.trim(), code }); }}>
        <h2 id="skipT">رد کردن قانون ایمنی</h2>
        <ul>{ask.rules.map((r) => <li key={r}>{policyText(r)}</li>)}</ul>
        <p id="skipM">این کار یک قانون ایمنی را رد می‌کند و در سابقه ثبت می‌شود. دلیلش را بنویس.</p>
        <label className="field"><span>دلیل</span>
          <textarea rows={2} required maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="field"><span>کد برنامهٔ کدساز</span>
          <CodeInput label="کد برنامهٔ کدساز" value={code} onChange={setCode} /></div>
        {ask.wrongCode && <div className="note bad" role="alert">کد درست نیست یا قبلاً استفاده شده؛ کد تازه را بنویس.</div>}
        <div className="row">
          <button className="btn-primary" disabled={!ready}>ثبت و ادامه</button>
          <button type="button" className="btn-ghost" onClick={() => close(null)}>انصراف</button>
        </div>
      </form>
    </div>
  );
}
