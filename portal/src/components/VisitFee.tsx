import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { ErrorNote } from "./ui";

interface View { credits?: number; missing?: number; available?: number; noAccount?: boolean }
const n = (v: number) => v.toLocaleString("fa-IR");

/**
 * A home visit set by staff: its cost, whether the customer has the credits, and the tick that they were told and agreed
 * (claude/Poshtiban_PC_Staff_Home_Visit_Design.md). The server checks again when the time is saved.
 * `onTold`: false = can't be saved yet, null = nothing to tell, a number = the cost the customer agreed to. `error`: the form's last refusal, asks again.
 */
export function VisitFee({ url, error, onTold }: { url: string; error: unknown; onTold: (told: number | null | false) => void }) {
  const [v, setV] = useState<View | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [agreed, setAgreed] = useState(0);   // the cost that was ticked: another cost needs a new tick, a time that clashed does not
  const [turn, setTurn] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let old = false;
    api<View>(url).then((x) => { if (!old) { setFailed(null); setV(x); } }, (e) => { if (!old) setFailed(e); });
    return () => { old = true; };
  }, [url, error, turn]);
  const told = !v || failed ? false : !v.credits ? null : agreed === v.credits && !v.missing && !v.noAccount ? v.credits : false;
  useLayoutEffect(() => { onTold(told); }, [told, onTold]);   // before the screen changes: the save button never lags behind the cost

  useEffect(() => () => onTold(null), [onTold]);
  // «دوباره ببین» goes away with a good answer: the keyboard stays here
  useLayoutEffect(() => { if (turn && document.activeElement === document.body) box.current?.focus(); }, [v, turn]);

  if (v && !v.credits && !failed) return null;
  const again = <div className="row-actions"><button type="button" className="btn-ghost" onClick={() => setTurn(turn + 1)}>دوباره ببین</button></div>;
  return (
    <div aria-live="polite" ref={box} tabIndex={-1}>
      {failed ? <><ErrorNote error={failed} />{again}</> : !v ? <p className="muted small">در حال بارگذاری…</p>
        : v.noAccount ? <div className="note warn">این مشتری حساب ندارد؛ فقط نوبت دفتر می‌شود گذاشت.</div> : <>
          <p>هزینهٔ آمدن کارشناس: <strong>{n(v.credits!)} اعتبار</strong>
            {v.available !== undefined ? <> · اعتبار مشتری: {n(v.available)} اعتبار</> : !v.missing && <> · اعتبار مشتری کافی است.</>}</p>
          {v.missing ? <><div className="note warn">مشتری {n(v.missing)} اعتبار کم دارد؛ اول باید اعتبار بخرد.</div>{again}</>
            : <label className="check"><input type="checkbox" checked={agreed === v.credits} onChange={(e) => setAgreed(e.target.checked ? v.credits! : 0)} />
                <span>هزینهٔ آمدن را به مشتری گفتم و قبول کرد.</span></label>}
        </>}
    </div>
  );
}
