import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../api";
import { CreditCheck, RefusalNote } from "./CreditCheck";
import { useAction } from "./ui";

export interface QuoteView {
  id: string; kind: "job" | "visit_fee" | "urgent_fee"; status: string; listCredits: number; offPercent: number; credits: number; reason: string | null;
  priceItemName: string | null; payMethod: "credits" | "direct" | null; tomanValue: number | null; doneAt: string | null; chargedAt: string | null;
  refundedAt: string | null; createdAt: string; dispute: string | null;
}
export interface CustomerMoney { quotes: QuoteView[]; confirmHours: number; disputeHours: number; creditToman: number }

const n = (v: number) => v.toLocaleString("fa-IR");
const REMOTE_LINE = "هیچ‌وقت مستقیم به کارشناس پول نده؛ همهٔ پرداخت‌ها از طریق سایت است.";
const ONSITE_LINE = "برای کار حضوری می‌توانی مستقیم به کارشناس پرداخت کنی؛ فقط همان مبلغی را بده که اینجا نوشته شده.";
const DISPUTE = { open: "اعتراض ثبت شد؛ در حال بررسی است.", approved: "اعتراض پذیرفته شد و اعتبار برگشت.", rejected: "اعتراض بررسی و رد شد." } as Record<string, string>;
export const hoursLeft = (from: string | null, hours: number) => (from ? Math.max(0, Math.ceil((new Date(from).getTime() + hours * 3_600_000 - Date.now()) / 3_600_000)) : 0);

/** Where a held fee (visit or urgent) stands. */
export const feeState = (q: QuoteView) => q.refundedAt ? "برگشت داده شد" : q.status === "accepted" ? "نگه داشته شده" : q.status === "charged" ? "پرداخت شد" : "برگشت داده شد";

/** The customer's money for one request: the visit fee and the job price, with accept / confirm / dispute (job money design §6–7). */
export function JobMoney({ code, onsite, money, reload }: { code: string; onsite: boolean; money: CustomerMoney; reload: () => Promise<unknown> }) {
  const act = useAction();
  const [disputing, setDisputing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [known, setKnown] = useState<boolean | null>(null);
  const call = (id: string, what: string, json: Record<string, unknown> = {}) => act.run(async () => {
    try { await api(`/api/customer/requests/${code}/quotes/${id}/${what}`, { method: "POST", json }); }
    catch (e) { if (e instanceof ApiError && e.code.startsWith("PRICE_CHANGED")) await reload(); throw e; } // the new amount shows, and the next press sends it
    setDisputing(null); setReason(""); await reload();
  });
  const sendDispute = (e: FormEvent, id: string) => { e.preventDefault(); void call(id, "dispute", { reason: reason.trim() }); };
  const fee = money.quotes.filter((q) => q.kind === "visit_fee").at(-1);
  const urgent = money.quotes.filter((q) => q.kind === "urgent_fee").at(-1);
  const job = money.quotes.filter((q) => q.kind === "job" && (q.status !== "cancelled" || q.payMethod === "direct")).at(-1);
  // paid to the technician but ended not fixed / cancelled: the customer can still object (the server checks the time limit)
  const directEnded = job?.payMethod === "direct" && (job.status === "not_fixed" || job.status === "cancelled");
  const toman = job ? job.tomanValue ?? job.credits * money.creditToman : 0;
  const disputeForm = (q: QuoteView) => disputing === q.id && (
    <form onSubmit={(e) => sendDispute(e, q.id)}>
      <label className="field"><span>دلیل اعتراض</span><textarea className="user-text" required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <button className="btn-primary" disabled={act.busy || reason.trim().length < 3}>ثبت اعتراض</button>
    </form>
  );
  const canDispute = (q: QuoteView) => !q.dispute && !q.refundedAt && hoursLeft(q.doneAt ?? q.chargedAt, money.disputeHours) > 0;
  if (!fee && !job && !urgent) return null;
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
      {job && <div>
        <p><strong>{job.priceItemName ?? job.reason}</strong></p>
        {job.priceItemName && job.reason && <p className="small">{job.reason}</p>}
        {job.offPercent > 0 && <p className="small">قیمت: {n(job.listCredits)} اعتبار · {n(job.offPercent)}٪ تخفیف اولین کار</p>}
        <p>{n(job.credits)} اعتبار{onsite ? ` (${n(toman)} تومان)` : ""}</p>
        <p className="muted small">{onsite ? ONSITE_LINE : REMOTE_LINE}</p>
        {job.status === "sent" && job.credits > 0 && <CreditCheck key={job.id} fee={job.credits} error={act.error} onKnown={setKnown} />}
        {job.status === "sent" && <div className="row-actions">
          <button type="button" className="btn-primary" disabled={act.busy || known === true} onClick={() => void call(job.id, "accept", { pay: "credits" })}>{onsite ? "پرداخت با اعتبار" : "قبول و نگه‌داشتن اعتبار"}</button>
          {onsite && <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void call(job.id, "accept", { pay: "direct", amountToman: toman })}>پرداخت مستقیم به کارشناس</button>}
          <button type="button" className="btn-danger-link" disabled={act.busy} onClick={() => void call(job.id, "decline")}>رد</button>
        </div>}
        {job.status === "accepted" && <p className="note ok">{job.payMethod === "direct" ? "پرداخت مستقیم به کارشناس پس از پایان کار." : "اعتبار نگه داشته شد؛ پس از پایان کار برداشته می‌شود."}</p>}
        {job.status === "not_fixed" && !directEnded && <p>مشکل از راه دور حل نشد و اعتباری برداشته نشد. <Link to="/customer/new?type=onsite">رزرو نوبت حضوری</Link></p>}
        {directEnded && <p>کارشناس نوشت کار انجام نشد. اگر به او پول داده‌ای، اعتراض بزن تا پشتیبانی بررسی کند.</p>}
        {directEnded && !job.dispute && !job.refundedAt && <button type="button" className="btn-ghost" onClick={() => setDisputing(job.id)}>اعتراض</button>}
        {job.status === "declined" && <p className="muted small">این قیمت را رد کردی.</p>}
        {job.status === "done" && !job.dispute && <div>
          <p>کار تمام شد. اگر راضی هستی تأیید کن؛ وگرنه تا {n(hoursLeft(job.doneAt, money.confirmHours))} ساعت دیگر خودکار تأیید می‌شود.</p>
          <div className="row-actions">
            <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void call(job.id, "confirm")}>تأیید</button>
            {canDispute(job) && <button type="button" className="btn-ghost" onClick={() => setDisputing(job.id)}>اعتراض</button>}
          </div>
        </div>}
        {job.status === "charged" && <p className="muted small">{job.payMethod === "direct" ? "پرداخت مستقیم انجام شد." : "پرداخت شد."}</p>}
        {job.status === "charged" && canDispute(job) && <button type="button" className="btn-ghost" onClick={() => setDisputing(job.id)}>اعتراض</button>}
        {job.dispute && <p className="muted small">{DISPUTE[job.dispute]}</p>}
        {disputeForm(job)}
      </div>}
    </section>
  );
}
