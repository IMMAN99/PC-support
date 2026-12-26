import { useEffect, useState } from "react";
import { api, latinDigits } from "../api";
import { PRICE_LATER, SERVICE_GROUP } from "../fa";
import { feeState, type QuoteView } from "./JobMoney";
import { Card, ErrorNote, useAction } from "./ui";

export interface StaffMoneyView { freeCheck: { startedAt: string; minutes: number; byPlan?: boolean } | null; quotes: QuoteView[] }
interface PriceItem { id: string; name: string; group: string; place: string; credits: number | null }

const n = (v: number) => v.toLocaleString("fa-IR");
const STATUS: Record<string, string> = { sent: "منتظر جواب مشتری", accepted: "مشتری قبول کرد", declined: "مشتری رد کرد", cancelled: "لغو شد",
  not_fixed: "حل نشد؛ اعتباری برداشته نشد", done: "انجام شد؛ منتظر تأیید مشتری", charged: "پرداخت شد" };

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
  const [note, setNote] = useState("");
  const [noShow, setNoShow] = useState(false);
  const [why, setWhy] = useState("");
  const loadPrices = () => { api<PriceItem[]>("/api/price-items").then(setPrices).catch(() => {}); };
  useEffect(() => { if (editable) loadPrices(); }, [editable]);
  const post = (path: string, json: Record<string, unknown> = {}) => act.run(async () => {
    try { await api(`/api/requests/${requestId}/${path}`, { method: "POST", json }); }
    // refused: the list may have changed while the form was open
    catch (e) { if (path === "quote") loadPrices(); throw e; }
    setNote(""); setNoShow(false); setWhy(""); setReason(""); setCredits(""); setPick(""); await reload();
  });
  const fee = money.quotes.filter((q) => q.kind === "visit_fee").at(-1);
  const urgent = money.quotes.filter((q) => q.kind === "urgent_fee").at(-1);
  const job = money.quotes.filter((q) => q.kind === "job" && q.status !== "cancelled").at(-1);
  const open = ["assigned", "in_progress", "waiting_customer", "appointment_scheduled"].includes(status);
  const canQuote = editable && open && (!job || ["sent", "declined", "not_fixed"].includes(job.status));
  const customCredits = Number(latinDigits(credits));
  const fits = prices.filter((p) => type === "remote" ? p.place === "any" : !home || p.place !== "office"); // as the server (technician-jobs.controller.ts)
  const written = pick === "custom" || fits.find((p) => p.id === pick)?.credits === null; // no fixed price: the amount and why are written here
  const quoteReady = written ? Number.isInteger(customCredits) && customCredits >= 1 && customCredits <= 3000 && reason.trim().length >= 3 : !!pick;
  const sendQuote = () => void post("quote", { ...(pick === "custom" ? {} : { priceItemId: pick }), ...(written ? { credits: customCredits, reason: reason.trim() } : {}) });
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
      {type === "remote" && !money.freeCheck && editable && open && !job && <div className="row">
        <label className="field"><span>شناسهٔ دستگاه در برنامهٔ اتصال</span><input dir="ltr" maxLength={60} value={deviceId} onChange={(e) => setDeviceId(e.target.value)} /></label>
        <button type="button" className="btn-ghost" disabled={act.busy || deviceId.trim().length < 4} onClick={() => void post("free-check", { deviceId })}>شروع بررسی رایگان</button>
      </div>}
      {job && <p>{job.priceItemName ?? job.reason} · {n(job.credits)} اعتبار{job.offPercent > 0 ? ` (${n(job.offPercent)}٪ تخفیف)` : ""}{job.payMethod === "direct" ? " · پرداخت مستقیم" : ""} · {STATUS[job.status] ?? job.status}</p>}
      {canQuote && <div className="action-panel">
        <label className="field"><span>کار</span>
          <select value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">انتخاب کن</option>
            {Object.entries(SERVICE_GROUP).map(([g, label]) => { const list = fits.filter((p) => p.group === g); return list.length > 0 && <optgroup key={g} label={label}>
              {list.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.credits === null ? PRICE_LATER : `${n(p.credits)} اعتبار`}</option>)}</optgroup>; })}
            <option value="custom">مبلغ دلخواه</option>
          </select></label>
        {written && <>
          <label className="field"><span>تعداد اعتبار</span><input inputMode="numeric" value={credits} onChange={(e) => setCredits(e.target.value)} /></label>
          <label className="field"><span>دلیل قیمت</span><input maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        </>}
        <button type="button" className="btn-primary" disabled={act.busy || !quoteReady} onClick={sendQuote}>فرستادن قیمت</button>
      </div>}
      {editable && job?.status === "accepted" && <div className="action-panel">
        <label className="field"><span>یادداشت کار (داخلی)</span><input maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="row-actions">
          <button type="button" className="btn-primary" disabled={act.busy || !note.trim()} onClick={() => void post("quote/done", { note: note.trim() })}>انجام شد</button>
          <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void post("quote/not-fixed", { note: note.trim() })}>حل نشد</button>
        </div>
      </div>}
    </Card>
  );
}
