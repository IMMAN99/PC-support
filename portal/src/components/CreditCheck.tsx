import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../api";

interface Answer { available: number; freeUrgent: boolean; paying: boolean }
const n = (v: number) => v.toLocaleString("fa-IR");
export const notEnough = (e: unknown) => e instanceof ApiError && e.code === "NOT_ENOUGH_CREDITS";

/** Whether the customer has the credit an option needs, said as soon as it is chosen (claude/Poshtiban_PC_Credit_Check_Design.md); the site's copy is creditGate() in app.js.
 *  Only an early answer: the server checks again and holds the credit, so a check that fails or is slow never stops anyone.
 *  `error`: the last refusal of the form; NOT_ENOUGH_CREDITS asks again. `onShort` must be stable (a state setter). */
export function CreditCheck({ fee, urgent, other, error, onShort }:
  { fee: number; urgent?: boolean; other?: { label: string; onPick: () => void }; error?: unknown; onShort: (short: boolean) => void }) {
  const [a, setA] = useState<Answer | null | undefined>(undefined);   // undefined: asking; null: no answer
  const at = useRef(0), turn = useRef(0);
  const free = !!urgent && !!a?.freeUrgent, short = !!a && !free && a.available < fee;
  const ask = (quiet: boolean) => {
    const mine = ++turn.current;
    at.current = performance.now();
    const answer = (x: Answer | null) => { if (mine === turn.current && (x || !quiet)) setA(x); };
    api<Answer>("/api/customer/credit-check").then((x) => answer(Number.isInteger(x?.available) ? x : null), () => answer(null));
    if (!quiet) setTimeout(() => setA((x) => (x === undefined && mine === turn.current ? null : x)), 5000);
  };
  useEffect(() => { ask(false); return () => { turn.current++; }; }, []);
  useEffect(() => { if (notEnough(error)) ask(false); }, [error]);
  useEffect(() => { onShort(short); return () => onShort(false); }, [short, onShort]);
  useEffect(() => {
    if (!short) return;
    // back from the buy page: look again, at most once in 3 seconds
    const back = () => { if (!document.hidden && performance.now() - at.current >= 3000) ask(true); };
    window.addEventListener("focus", back); document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [short]);

  if (a === null) return null;
  if (!a) return <p className="note" role="status">داریم اعتبارت را می‌بینیم…</p>;
  if (free) return <p className="note ok" role="status">این درخواست فوری با اشتراک تو رایگان است.</p>;
  if (!short) return <p className="note ok" role="status">اعتبار تو {n(a.available)} است؛ کافی است.</p>;
  return (
    <div className="note warn" role="status">
      <p><strong>{n(fee)} اعتبار لازم است. تو {n(a.available)} داری و {n(fee - a.available)} کم داری.</strong></p>
      {a.paying && <p>یک پرداخت تو هنوز در حال بررسی است. اگر پول از کارتت کم شده، دوباره نخر؛ نتیجه تا چند دقیقهٔ دیگر معلوم می‌شود.</p>}
      <p>بعد از خرید به همین صفحه برگرد؛ چیزهایی که نوشته‌ای می‌ماند.</p>
      <div className="row-actions">
        <Link className="btn btn-primary" to={`/customer/credits?need=${fee - a.available}`} target="_blank">خرید اعتبار</Link>
        {other && <button type="button" className="btn-ghost" onClick={other.onPick}>{other.label}</button>}
      </div>
    </div>
  );
}
