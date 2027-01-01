import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, ApiError, linesOff } from "../api";
import { PRICE_LATER, SERVICE_GROUP } from "../fa";
import { CreditCheck, RefusalNote } from "./CreditCheck";
import { CountSelect, fitsPlace, type ServiceList } from "./ServicePicker";
import { useAction } from "./ui";

export interface QuoteView {
  id: string; kind: "job" | "visit_fee" | "urgent_fee"; status: string; listCredits: number; offPercent: number; credits: number; reason: string | null;
  priceItemId: string | null; priceItemName: string | null; payMethod: "credits" | "direct" | null; tomanValue: number | null; doneAt: string | null; chargedAt: string | null;
  refundedAt: string | null; createdAt: string; dispute: string | null; quantity: number; byCustomer: boolean; toldAt: string | null;
  payToman?: number | null; // staff only: what the technician gets
}
export interface CustomerMoney { quotes: QuoteView[]; home: boolean; confirmHours: number; disputeHours: number; creditToman: number; welcome: { percent: number; left: number } }

const n = (v: number) => v.toLocaleString("fa-IR");
const REMOTE_LINE = "هیچ‌وقت مستقیم به کارشناس پول نده؛ همهٔ پرداخت‌ها از طریق سایت است.";
const ONSITE_LINE = "برای کار حضوری می‌توانی مستقیم به کارشناس پرداخت کنی؛ فقط همان مبلغی را بده که اینجا نوشته شده.";
const DISPUTE = { open: "اعتراض ثبت شد؛ در حال بررسی است.", approved: "اعتراض پذیرفته شد و اعتبار برگشت.", rejected: "اعتراض بررسی و رد شد." } as Record<string, string>;
export const hoursLeft = (from: string | null, hours: number) => (from ? Math.max(0, Math.ceil((new Date(from).getTime() + hours * 3_600_000 - Date.now()) / 3_600_000)) : 0);

/** Where a held fee (visit or urgent) stands. */
export const feeState = (q: QuoteView) => q.refundedAt ? "برگشت داده شد" : q.status === "accepted" ? "نگه داشته شده" : q.status === "charged" ? "پرداخت شد" : "برگشت داده شد";

/** «نصب آفیس × ۲» */
export const timesName = (name: string | null, quantity = 1) => `${name ?? ""}${quantity > 1 ? ` × ${n(quantity)}` : ""}`;

const noop = () => {}; // too little credit doesn't stop adding: the service waits until they buy
/** The customer wants one more service while the job runs: they see its price here, and it is held when the technician takes it on. */
function AddService({ onsite, money, busy, open, error, onAdd, onClose }:
  { onsite: boolean; money: CustomerMoney; busy: boolean; open: string[]; error: unknown; onAdd: (json: Record<string, unknown>) => void; onClose: () => void }) {
  const [list, setList] = useState<ServiceList | null>(null);
  const [failed, setFailed] = useState(false);
  const [id, setId] = useState(""), [count, setCount] = useState(1);
  const load = () => { setFailed(false); api<ServiceList>("/api/services").then(setList).catch(() => setFailed(true)); };
  useEffect(load, []);
  useEffect(() => { if (error instanceof ApiError && /^(TOTAL_CHANGED|INVALID_SERVICES)/.test(error.code)) load(); }, [error]); // the list on this page is old
  const fits = (list?.services ?? []).filter((s) => fitsPlace(onsite ? "onsite" : "remote", money.home, s.place) && !open.includes(s.id)), s = fits.find((x) => x.id === id);
  const full = (s?.credits ?? 0) * count, credits = full - linesOff([full], money.welcome.percent, money.welcome.left)[0];
  if (failed) return <p className="note warn" role="status">فهرست خدمات نیامد. <button type="button" className="btn-ghost" onClick={load}>دوباره ببین</button></p>;
  return <div className="action-panel">
    <label className="field"><span>خدمت</span><select value={s ? id : ""} onChange={(e) => { setId(e.target.value); setCount(1); }}>
      <option value="">انتخاب کن</option>
      {Object.entries(SERVICE_GROUP).map(([g, label]) => { const rows = fits.filter((x) => x.group === g); return rows.length > 0 && <optgroup key={g} label={label}>
        {rows.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.credits === null ? PRICE_LATER : `${n(x.credits)} اعتبار`}</option>)}</optgroup>; })}</select></label>
    {s && <CountSelect name={s.name} credits={s.credits} value={count} onChange={setCount} />}
    {s && <p className="small" role="status">{s.credits === null ? PRICE_LATER : `با قبول کارشناس، ${n(credits)} اعتبار نگه داشته می‌شود.`}</p>}
    {credits > 0 && <CreditCheck fee={credits} onKnown={noop} />}
    <div className="row-actions">
      <button type="button" className="btn-primary" disabled={busy || !s} onClick={() => onAdd({ id, count, credits })}>اضافه کردن</button>
      <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>
    </div>
  </div>;
}

/** The customer's money for one request: the fees, and every service with its own answer: accept some or all, confirm, dispute (services design §4–5). */
export function JobMoney({ code, onsite, running, handedOver, money, reload }:
  { code: string; onsite: boolean; running: boolean; handedOver?: boolean; money: CustomerMoney; reload: () => Promise<unknown> }) {
  const [adding, setAdding] = useState(false);
  const act = useAction();
  const [disputing, setDisputing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [known, setKnown] = useState<boolean | null>(null);
  const [unticked, setUnticked] = useState<string[]>([]);
  // A price that comes by itself beside others, or with another amount, waits for its own tick: a press must never accept what the customer hasn't read.
  const sentNow = money.quotes.filter((q) => q.kind === "job" && q.status === "sent"), [seen, setSeen] = useState(sentNow), [late, setLate] = useState<string[]>([]);
  if (sentNow.length !== seen.length || sentNow.some((q, i) => q.id !== seen[i].id || q.listCredits !== seen[i].listCredits)) {
    const fresh = seen.length ? sentNow.filter((q) => !seen.some((s) => s.id === q.id && s.listCredits === q.listCredits)).map((q) => q.id) : [];
    setSeen(sentNow); setLate(sentNow.length ? [...late, ...fresh] : []); setUnticked([...unticked, ...fresh]);
  }
  const call = (path: string, json: Record<string, unknown>) => act.run(async () => {
    try { await api(`/api/customer/requests/${code}/${path}`, { method: "POST", json }); }
    catch (e) { if (e instanceof ApiError && /^(PRICE|TOTAL|QUOTE)_CHANGED/.test(e.code)) await reload(); throw e; } // the new amount shows, and the next press sends it
    setDisputing(null); setReason(""); setUnticked(late); setAdding(false); await reload();
  });
  const sendDispute = (e: FormEvent, id: string) => { e.preventDefault(); void call(`quotes/${id}/dispute`, { reason: reason.trim() }); };
  const fee = money.quotes.filter((q) => q.kind === "visit_fee").at(-1);
  const urgent = money.quotes.filter((q) => q.kind === "urgent_fee").at(-1);
  const jobs = money.quotes.filter((q) => q.kind === "job" && (q.status !== "cancelled" || q.payMethod === "direct"));
  const offers = jobs.filter((q) => q.status === "sent"), rest = jobs.filter((q) => q.status !== "sent");
  const picked = offers.filter((q) => !unticked.includes(q.id)), ids = picked.map((q) => q.id);
  const off = linesOff(picked.map((q) => q.listCredits), money.welcome.percent, money.welcome.left).reduce((a, b) => a + b, 0);
  const total = picked.reduce((sum, q) => sum + q.listCredits, 0) - off, toman = total * money.creditToman;
  const confirmable = rest.filter((q) => q.status === "done" && !q.dispute);
  const disputeForm = (q: QuoteView) => disputing === q.id && (
    <form onSubmit={(e) => sendDispute(e, q.id)}>
      <label className="field"><span>دلیل اعتراض</span><textarea className="user-text" required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button className="btn-primary" disabled={act.busy || reason.trim().length < 3}>ثبت اعتراض</button>
    </form>
  );
  const canDispute = (q: QuoteView) => !q.dispute && !q.refundedAt && ((q.status === "done" && !q.toldAt) || hoursLeft(q.toldAt ?? q.doneAt ?? q.chargedAt, money.disputeHours) > 0);
  const name = (q: QuoteView) => timesName(q.priceItemName ?? q.reason, q.quantity);
  const objection = (q: QuoteView) => <button type="button" className="btn-ghost" aria-label={`اعتراض: ${name(q)}`} onClick={() => setDisputing(q.id)}>اعتراض</button>;
  if (!fee && !jobs.length && !urgent && !running) return null;
  return (
    <section className="card">
      <h2>هزینه</h2>
      <RefusalNote error={act.error} known={known} />
      {urgent && <p>هزینهٔ فوری: {n(urgent.credits)} اعتبار ({feeState(urgent)})</p>}
      {fee && <div>
        <p>هزینهٔ آمدن کارشناس: {n(fee.credits)} اعتبار ({feeState(fee)})</p>
        {fee.status === "charged" && canDispute(fee) && <button type="button" className="btn-ghost" onClick={() => setDisputing(fee.id)}>اعتراض</button>}
        {fee.dispute && <p className="muted small">{DISPUTE[fee.dispute]}</p>}
        {disputeForm(fee)}
      </div>}
      {offers.length > 0 && <div className="service-offers">
        <ul className="plain">{offers.map((q) => <li key={q.id} className="service-row">
          {offers.length > 1 || late.includes(q.id) ? <label className="check"><input type="checkbox" checked={ids.includes(q.id)}
            onChange={(e) => setUnticked((x) => e.target.checked ? x.filter((id) => id !== q.id) : [...x, q.id])} /><span><strong>{name(q)}</strong></span></label> : <strong>{name(q)}</strong>}
          <span className="nw">{n(q.listCredits)} اعتبار</span>
          {q.priceItemName && q.reason && <p className="small">{q.reason}</p>}
        </li>)}</ul>
        {off > 0 && <p className="small">{n(money.welcome.percent)}٪ تخفیف اولین درخواست، تا {n(money.welcome.left)} اعتبار: {n(off)} اعتبار کمتر</p>}
        <p role="status"><strong>{offers.length > 1 ? "جمع انتخاب‌شده‌ها: " : ""}{n(total)} اعتبار{onsite ? ` (${n(toman)} تومان)` : ""}</strong></p>
        <p className="muted small">{onsite ? ONSITE_LINE : REMOTE_LINE}</p>
        {total > 0 && <CreditCheck fee={total} error={act.error} onKnown={setKnown} />}
        {known === true && offers.length > 1 && <p className="small">می‌توانی بعضی را قبول کنی یا اعتبار بخری.</p>}
        <div className="row-actions">
          <button type="button" className="btn-primary" disabled={act.busy || known === true || !ids.length} onClick={() => void call("services/accept", { ids, pay: "credits", credits: total })}>
            {onsite ? "پرداخت با اعتبار" : offers.length === 1 ? "قبول و نگه‌داشتن اعتبار" : picked.length === offers.length ? "قبول همه" : "قبول انتخاب‌شده‌ها"}</button>
          {onsite && <button type="button" className="btn-ghost" disabled={act.busy || !ids.length} onClick={() => void call("services/accept", { ids, pay: "direct", credits: total, amountToman: toman })}>پرداخت مستقیم به کارشناس</button>}
          <button type="button" className="btn-danger-link" disabled={act.busy || !ids.length} onClick={() => void call("services/refuse", { ids })}>رد</button>
        </div>
      </div>}
      {rest.length > 0 && <ul className="plain">{rest.map((q) => {
        // paid to the technician but ended not done / cancelled: the customer can still object (the server checks the time limit)
        const directEnded = q.payMethod === "direct" && (q.status === "not_fixed" || q.status === "cancelled");
        return <li key={q.id} className="service-row">
          <strong>{name(q)}</strong>
          <span className="nw">{q.status === "asked" && !q.listCredits ? PRICE_LATER : `${n(q.credits)} اعتبار${onsite && q.tomanValue !== null ? ` (${n(q.tomanValue)} تومان)` : ""}`}</span>
          {q.status === "asked" && <><p className="muted small">منتظر بررسی کارشناس</p>
            {q.byCustomer && <div className="row-actions"><button type="button" className="btn-ghost" aria-label={`حذف: ${name(q)}`} disabled={act.busy} onClick={() => void call("services/remove", { ids: [q.id] })}>حذف</button></div>}</>}
          {q.status === "accepted" && <p className="small">{q.payMethod === "direct" ? "پرداخت مستقیم به کارشناس پس از پایان کار." : "اعتبار نگه داشته شد؛ پس از پایان کار برداشته می‌شود."}</p>}
          {q.status === "not_fixed" && !directEnded && <p className="small">انجام نشد و اعتباری برداشته نشد.</p>}
          {directEnded && <p className="small">کارشناس نوشت کار انجام نشد. اگر به او پول داده‌ای، اعتراض بزن تا پشتیبانی بررسی کند.</p>}
          {q.status === "declined" && <p className="muted small">این قیمت را رد کردی.</p>}
          {q.status === "charged" && <p className="muted small">{q.payMethod === "direct" ? "پرداخت مستقیم انجام شد." : "پرداخت شد."}</p>}
          {q.status === "done" && !q.dispute && <p className="small">این خدمت تمام شد. اگر راضی هستی تأیید کن{q.toldAt ? `؛ وگرنه تا ${n(hoursLeft(q.toldAt, money.confirmHours))} ساعت دیگر خودکار تأیید می‌شود.` : "."}</p>}
          {q.dispute && <p className="muted small">{DISPUTE[q.dispute]}</p>}
          {!q.dispute && (q.status === "done" || (q.status === "charged" && canDispute(q)) || (directEnded && !q.refundedAt)) && <div className="row-actions">
            {q.status === "done" && <button type="button" className="btn-primary" aria-label={`تأیید: ${name(q)}`} disabled={act.busy} onClick={() => void call("services/confirm", { ids: [q.id] })}>تأیید</button>}
            {(directEnded || canDispute(q)) && objection(q)}
          </div>}
          {disputeForm(q)}
        </li>;
      })}</ul>}
      {confirmable.length > 1 && <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void call("services/confirm", { ids: confirmable.map((q) => q.id) })}>تأیید همه</button>}
      {running && (adding
        ? <AddService {...{ onsite, money }} busy={act.busy} error={act.error} onClose={() => { act.setError(null); setAdding(false); }} open={jobs.filter((q) => ["asked", "sent", "accepted"].includes(q.status)).map((q) => q.priceItemId ?? "")} onAdd={(json) => void call("services", json)} />
        : <button type="button" className="btn-ghost" onClick={() => { act.setError(null); setAdding(true); }}>اضافه کردن خدمت</button>)}
      {!onsite && !handedOver && jobs.some((q) => q.status === "not_fixed") && <p><Link to="/dashboard/my/new?type=onsite">رزرو نوبت حضوری</Link></p>}
    </section>
  );
}
