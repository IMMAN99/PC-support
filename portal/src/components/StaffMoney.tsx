import { useEffect, useState } from "react";
import { api, latinDigits } from "../api";
import { PRICE_LATER, SERVICE_GROUP } from "../fa";
import { feeState, timesName, type QuoteView } from "./JobMoney";
import { Card, ErrorNote, useAction } from "./ui";

export interface StaffMoneyView { freeCheck: { startedAt: string; minutes: number; byPlan?: boolean } | null; quotes: QuoteView[] }
interface PriceItem { id: string; name: string; group: string; place: string; credits: number | null }

const n = (v: number) => v.toLocaleString("fa-IR");
const STATUS: Record<string, string> = { asked: "مشتری خواسته است", sent: "منتظر جواب مشتری", accepted: "مشتری قبول کرد", declined: "مشتری رد کرد", cancelled: "لغو شد",
  not_fixed: "انجام نشد؛ اعتباری برداشته نشد", done: "انجام شد؛ منتظر تأیید مشتری", charged: "پرداخت شد" };

const whole = (v: string) => (/^\d+$/.test(latinDigits(v.trim())) ? Number(latinDigits(v.trim())) : NaN);
const amountOk = (credits: string, reason: string) => whole(credits) >= 1 && whole(credits) <= 3000 && reason.trim().length >= 3;

/** The amount and the reason for work without a fixed price. */
function Amount({ credits, setCredits, reason, setReason }: { credits: string; setCredits: (v: string) => void; reason: string; setReason: (v: string) => void }) {
  return <>
    <label className="field"><span>تعداد اعتبار</span><input inputMode="numeric" value={credits} onChange={(e) => setCredits(e.target.value)} /></label>
    <label className="field"><span>دلیل قیمت</span><input maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
  </>;
}

/** A service the customer asked for: its price goes out as it is, or with the amount written here. */
function Asked({ q, name, busy, onSend }: { q: QuoteView; name: string; busy: boolean; onSend: (json: Record<string, unknown>) => void }) {
  const [credits, setCredits] = useState(""), [reason, setReason] = useState(q.reason ?? "");
  const written = !q.listCredits;
  return <>
    {written && <Amount {...{ credits, setCredits, reason, setReason }} />}
    <button type="button" className="btn-primary" aria-label={`فرستادن قیمت: ${name}`} disabled={busy || (written && !amountOk(credits, reason))}
      onClick={() => onSend(written ? { credits: whole(credits), reason: reason.trim() } : {})}>فرستادن قیمت</button>
  </>;
}

/** The money panel on a request (job money design §7). Editable only for the assignee; admins see it read-only. */
export function StaffMoney({ requestId, type, home, status, money, editable, reload }: {
  requestId: string; type: string; home: boolean; status: string; money: StaffMoneyView; editable: boolean; reload: () => Promise<unknown>;
}) {
  const act = useAction();
  const [prices, setPrices] = useState<PriceItem[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [pick, setPick] = useState("");
  const [credits, setCredits] = useState("");
  const [reason, setReason] = useState("");
  const [count, setCount] = useState("1");
  const [short, setShort] = useState(false);
  const [noShow, setNoShow] = useState(false);
  const [why, setWhy] = useState("");
  const loadPrices = () => { api<PriceItem[]>("/api/price-items").then(setPrices).catch(() => {}); };
  useEffect(() => { if (editable) loadPrices(); }, [editable]);
  const post = (path: string, json: Record<string, unknown> = {}) => act.run(async () => {
    let r: { short?: boolean } | undefined;
    try { r = await api<{ short?: boolean }>(`/api/requests/${requestId}/${path}`, { method: "POST", json }); }
    // refused: the list may have changed while the form was open
    catch (e) { if (path === "quote") loadPrices(); throw e; }
    setShort(r?.short === true); setCount("1"); setNoShow(false); setWhy(""); setReason(""); setCredits(""); setPick(""); await reload();
  });
  const fee = money.quotes.filter((q) => q.kind === "visit_fee").at(-1);
  const urgent = money.quotes.filter((q) => q.kind === "urgent_fee").at(-1);
  const jobs = money.quotes.filter((q) => q.kind === "job" && q.status !== "cancelled");
  const open = ["assigned", "in_progress", "waiting_customer", "appointment_scheduled"].includes(status);
  const live = jobs.filter((q) => ["asked", "sent", "accepted"].includes(q.status)), waiting = jobs.filter((q) => q.status === "sent");
  const canAdd = editable && open && live.length < 10;
  const fits = prices.filter((p) => (type === "remote" ? p.place === "any" : !home || p.place !== "office") // as the server (technician-jobs.controller.ts)
    && !live.some((q) => q.priceItemId === p.id));
  const written = pick === "custom" || fits.find((p) => p.id === pick)?.credits === null; // no fixed price: the amount and why are written here
  const needsWhy = !written && money.quotes.some((q) => q.kind === "job" && q.byCustomer); // the customer chose services: one more needs a why
  const times = whole(count), countOk = pick === "custom" || (times >= 1 && times <= 20);
  const ready = !!pick && countOk && (written ? amountOk(credits, reason) : !needsWhy || reason.trim().length >= 3);
  const sendQuote = () => void post("quote", { ...(pick === "custom" ? {} : { priceItemId: pick, ...(times > 1 ? { count: times } : {}) }),
    ...(written ? { credits: whole(credits), reason: reason.trim() } : needsWhy ? { reason: reason.trim() } : {}) });
  const minutesLeft = money.freeCheck ? Math.max(0, Math.ceil((new Date(money.freeCheck.startedAt).getTime() + money.freeCheck.minutes * 60_000 - Date.now()) / 60_000)) : 0;

  return (
    <Card title="هزینه" icon="list">
      <ErrorNote error={act.error} />
      {urgent && <p>هزینهٔ فوری: {n(urgent.credits)} اعتبار · {feeState(urgent)}</p>}
      {fee && <p>هزینهٔ آمدن کارشناس: {n(fee.credits)} اعتبار · {STATUS[fee.status] ?? fee.status}</p>}
      {editable && fee?.status === "accepted" && <div className="row-actions">
        <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void post("visit/happened")}>کارشناس رسید</button>
        <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => setNoShow(true)}>مشتری نبود</button>
      </div>}
      {noShow && <div className="action-panel">
        <label className="field"><span>چه شد؟</span><textarea maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
        <button type="button" className="btn-danger" disabled={act.busy || why.trim().length < 3} onClick={() => void post("visit/no-show", { reason: why.trim() })}>ثبت نبودن مشتری</button>
      </div>}
      {type === "remote" && money.freeCheck && <p className="small">بررسی رایگان{money.freeCheck.byPlan ? " (طرح)" : ""}: {n(money.freeCheck.minutes)} دقیقه · {n(minutesLeft)} دقیقه مانده</p>}
      {type === "remote" && !money.freeCheck && editable && open && !jobs.some((q) => q.status !== "asked") && <div className="row">
        <label className="field"><span>شناسهٔ دستگاه در برنامهٔ اتصال</span><input dir="ltr" maxLength={60} value={deviceId} onChange={(e) => setDeviceId(e.target.value)} /></label>
        <button type="button" className="btn-ghost" disabled={act.busy || deviceId.trim().length < 4} onClick={() => void post("free-check", { deviceId })}>شروع بررسی رایگان</button>
      </div>}
      {jobs.length > 0 && <ul className="plain">{jobs.map((q) => { const name = timesName(q.priceItemName ?? q.reason, q.quantity); return <li key={q.id} className="service-row">
        <strong>{name}</strong>
        <span className="nw">{q.status === "asked" && !q.listCredits ? PRICE_LATER : `${n(q.credits)} اعتبار`}</span>
        <p className="small">{STATUS[q.status] ?? q.status}{q.offPercent > 0 ? ` · ${n(q.offPercent)}٪ تخفیف` : ""}{q.payMethod === "direct" ? " · پرداخت مستقیم" : ""}{q.payToman ? ` · سهم تو ${n(q.payToman)} تومان` : ""}</p>
        {q.priceItemName && q.reason && <p className="muted small">{q.reason}</p>}
        {editable && open && ["asked", "sent", "accepted"].includes(q.status) && <div className="row-actions">
          {q.status === "asked" && <Asked q={q} name={name} busy={act.busy} onSend={(json) => void post(`quotes/${q.id}/send`, json)} />}
          {q.status === "accepted" ? <>
            <button type="button" className="btn-primary" aria-label={`انجام شد: ${name}`} disabled={act.busy} onClick={() => void post(`quotes/${q.id}/done`)}>انجام شد</button>
            <button type="button" className="btn-ghost" aria-label={`انجام نشد: ${name}`} disabled={act.busy} onClick={() => void post(`quotes/${q.id}/not-done`)}>انجام نشد</button>
          </> : <button type="button" className="btn-ghost" aria-label={`حذف: ${name}`} disabled={act.busy} onClick={() => void post(`quotes/${q.id}/remove`)}>حذف</button>}
        </div>}
      </li>; })}</ul>}
      {waiting.length > 1 && <p className="small">منتظر جواب مشتری: {n(waiting.reduce((sum, q) => sum + q.credits, 0))} اعتبار</p>}
      {short && <p className="note warn" role="status">مشتری اعتبار کافی ندارد؛ بعد از خرید خودش قبول می‌کند.</p>}
      {canAdd && <div className="action-panel">
        <label className="field"><span>کار</span>
          <select value={pick} onChange={(e) => { setPick(e.target.value); setCount("1"); }}>
            <option value="">انتخاب کن</option>
            {Object.entries(SERVICE_GROUP).map(([g, label]) => { const list = fits.filter((p) => p.group === g); return list.length > 0 && <optgroup key={g} label={label}>
              {list.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.credits === null ? PRICE_LATER : `${n(p.credits)} اعتبار`}</option>)}</optgroup>; })}
            <option value="custom">مبلغ دلخواه</option>
          </select></label>
        {pick && pick !== "custom" && !written && <label className="field"><span>تعداد</span><input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} /></label>}
        {written && <Amount {...{ credits, setCredits, reason, setReason }} />}
        {needsWhy && pick && <label className="field"><span>چرا این خدمت لازم است؟ (مشتری می‌بیند)</span><input maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
        <button type="button" className="btn-primary" disabled={act.busy || !ready} onClick={sendQuote}>فرستادن قیمت</button>
      </div>}
    </Card>
  );
}
