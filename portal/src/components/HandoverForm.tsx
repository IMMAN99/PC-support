import { useEffect, useState } from "react";
import { api } from "../api";
import { PRICE_LATER, SERVICE_GROUP } from "../fa";
import { type Chosen, CountSelect } from "./ServicePicker";

interface Item { id: string; name: string; group: string; credits: number | null }
export interface HandoverBody { text: string; note?: string; services: { id: string; count: number }[] }

/** «نیاز به خدمات حضوری»: one text for the customer, one for the next technician, and the services needed if known (services design §7). */
export function HandoverForm({ busy, onSend, onClose }: { busy: boolean; onSend: (b: HandoverBody) => void; onClose: () => void }) {
  const [list, setList] = useState<Item[]>([]);
  const [text, setText] = useState(""), [note, setNote] = useState("");
  const [chosen, setChosen] = useState<Chosen>({});
  useEffect(() => { api<Item[]>("/api/price-items").then((x) => { if (Array.isArray(x)) setList(x); }).catch(() => {}); }, []); // without it the next technician adds them
  const picked = list.filter((s) => chosen[s.id]), short = text.trim().length < 10;
  return (
    <div className="action-panel" role="group" aria-labelledby="hoT">
      <h3 id="hoT">نیاز به خدمات حضوری</h3>
      <p className="note warn small">خدمتی را که تمام کرده‌ای اول «انجام شد» بزن. خدمت‌های تمام‌نشده «انجام نشد» می‌شوند و اعتبارشان به مشتری برمی‌گردد.</p>
      <label className="field"><span>مشکل چیست، چه کاری انجام شد و چرا حضوری لازم است؟ (مشتری می‌خواند)<em className="req" aria-hidden="true"> *</em></span>
        <textarea autoFocus required minLength={10} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /></label>
      <label className="field"><span>نکته برای کارشناس حضوری (مشتری نمی‌بیند)</span>
        <textarea maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      {list.length > 0 && picked.length < 10 && <label className="field"><span>خدمت‌های لازم (اختیاری)</span>
        <select value="" onChange={(e) => { if (e.target.value) setChosen({ ...chosen, [e.target.value]: 1 }); }}>
          <option value="">انتخاب کن</option>
          {Object.entries(SERVICE_GROUP).map(([g, label]) => { const rows = list.filter((s) => s.group === g && !chosen[s.id]); return rows.length > 0 && <optgroup key={g} label={label}>
            {rows.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.credits === null ? PRICE_LATER : `${s.credits.toLocaleString("fa-IR")} اعتبار`}</option>)}</optgroup>; })}</select></label>}
      {picked.length > 0 && <ul className="plain">{picked.map((s) => <li key={s.id} className="service-row"><strong>{s.name}</strong>
        <CountSelect name={s.name} credits={s.credits} value={chosen[s.id]} onChange={(c) => setChosen({ ...chosen, [s.id]: c })} />
        <div className="row-actions"><button type="button" className="btn-ghost" aria-label={`حذف: ${s.name}`} onClick={() => { const { [s.id]: _, ...rest } = chosen; setChosen(rest); }}>حذف</button></div></li>)}</ul>}
      <div className="row">
        <button type="button" className="btn-primary" disabled={busy || short} aria-describedby={short ? "hoWhy" : undefined}
          onClick={() => onSend({ text: text.trim(), note: note.trim() || undefined, services: picked.map((s) => ({ id: s.id, count: chosen[s.id] })) })}>فرستادن برای مشتری</button>
        <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>
      </div>
      {short && <p className="why" id="hoWhy">متن مشتری را بنویس؛ دست‌کم ۱۰ حرف.</p>}
    </div>
  );
}
