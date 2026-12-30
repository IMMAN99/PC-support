import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../api";
import { ErrorNote } from "./ui";

interface Answer { available: number; freeUrgent: boolean; paying: boolean }
const n = (v: number) => v.toLocaleString("fa-IR");
const notEnough = (e: unknown) => e instanceof ApiError && e.code === "NOT_ENOUGH_CREDITS";

/** Whether the customer has the credit an option needs, said as soon as it is chosen (claude/Poshtiban_PC_Credit_Check_Design.md); the site's copy is creditGate() in app.js.
 *  Only an early answer: the server checks again and holds the credit, so a check that fails or is slow never stops anyone.
 *  `error`: the last refusal of the form; NOT_ENOUGH_CREDITS asks again. `onKnown` (a state setter): true too little, false not that we know, null this says nothing (no answer). */
export function CreditCheck({ fee, urgent, other, error, onKnown }:
  { fee: number; urgent?: boolean; other?: { label: string; onPick: () => void }; error?: unknown; onKnown: (short: boolean | null) => void }) {
  const [a, setA] = useState<Answer | null | undefined>(undefined);   // undefined: asking; null: no answer
  const at = useRef(0), turn = useRef(0), box = useRef<HTMLDivElement>(null), inside = useRef(false);
  const free = !!urgent && !!a?.freeUrgent, short = !!a && !free && a.available < fee;
  const ask = (quiet: boolean) => {
    const mine = ++turn.current;
    at.current = performance.now();
    const answer = (x: Answer | null) => { if (mine === turn.current && (x || !quiet)) setA(x); };
    api<Answer>("/api/customer/credit-check").then((x) => answer(Number.isInteger(x?.available) ? x : null), () => answer(null));
    if (quiet) return;
    setA(undefined);
    setTimeout(() => setA((x) => (x === undefined && mine === turn.current ? null : x)), 5000);
  };
  useEffect(() => { ask(false); return () => { turn.current++; }; }, []);
  useEffect(() => { if (notEnough(error)) ask(false); }, [error]);
  const known = a === null ? null : short;
  useEffect(() => { onKnown(known); return () => onKnown(null); }, [known, onKnown]);
  // the focused button went away with the old answer: the keyboard stays here
  useEffect(() => { if (inside.current && document.activeElement === document.body) box.current?.focus(); }, [a]);
  useEffect(() => {
    if (!short) return;
    // back from the buy page: look again, at most once in 3 seconds
    const back = () => { if (!document.hidden && performance.now() - at.current >= 3000) ask(true); };
    window.addEventListener("focus", back); document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [short]);

  return (
    <div ref={box} role="status" tabIndex={-1} onFocus={() => { inside.current = true; }} onBlur={(e) => { if (e.target.isConnected) inside.current = false; }}
      className={a === null ? undefined : `note${!a ? "" : short ? " warn" : " ok"}`}>
      {a === undefined && <p>داریم اعتبارت را می‌بینیم…</p>}
      {free && <p>این درخواست فوری با اشتراک تو رایگان است.</p>}
      {a && !free && !short && <p>اعتبار تو {n(a.available)} است؛ کافی است.</p>}
      {a && short && <>
        <p><strong>{n(fee)} اعتبار لازم است. تو {n(a.available)} داری و {n(fee - a.available)} کم داری.</strong></p>
        {a.paying && <p>یک پرداخت تو هنوز در حال بررسی است. اگر پول از کارتت کم شده، دوباره نخر؛ نتیجه تا چند دقیقهٔ دیگر معلوم می‌شود.</p>}
        <p>بعد از خرید به همین صفحه برگرد؛ چیزهایی که نوشته‌ای می‌ماند.</p>
        <div className="row-actions">
          <Link className="btn btn-primary" to={`/dashboard/my/credits?need=${fee - a.available}`} target="_blank">خرید اعتبار</Link>
          {other && <button type="button" className="btn-ghost" onClick={other.onPick}>{other.label}</button>}
          <button type="button" className="btn-ghost" onClick={() => ask(false)}>دوباره ببین</button>
        </div>
      </>}
    </div>
  );
}

/** A form's refusal, unless the credit check beside it already says it with numbers. */
export function RefusalNote({ error, known }: { error: unknown; known: boolean | null }) {
  if (!notEnough(error)) return <ErrorNote error={error} />;
  return known === null ? <><ErrorNote error={error} /><p className="small"><Link to="/dashboard/my/credits?need=1" target="_blank">خرید اعتبار</Link></p></> : null;
}
