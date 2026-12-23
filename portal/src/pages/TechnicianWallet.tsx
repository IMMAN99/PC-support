import { useCallback, useEffect, useState } from "react";
import { FreshError } from "../components/FreshError";
import { api, faDate, faDigits, latinDigits } from "../api";
import { ErrorNote, Icon, useAction } from "../components/ui";

export interface Wallet {
  available: number; waiting: number; owed: number; debtLimitToman: number; minWithdrawalToman: number; disputeHours?: number; shebaWaitDays?: number;
  lines: { id: string; at: string; change: number; reason: string; requestCode: string | null; availableAt: string | null; waiting: boolean; waitingFor?: "repayment"; percent?: number | null }[];
  sheba?: { last4: string; holder: string; changedAt: string } | null;
  payout?: { id: string; amountToman: number; status: string; createdAt: string } | null;
}
export const n = (v: number) => v.toLocaleString("fa-IR");
export const WALLET_REASON: Record<string, string> = {
  job_earning: "سهم کار", earning_reversal: "برگشت سهم", direct_job_share: "سهم شرکت از کار نقدی",
  dispute_refund: "بازپرداخت به مشتری", repayment: "پرداخت بدهی", payout_hold: "درخواست برداشت", payout_release: "برگشت برداشت",
};
export const PAYOUT_STATUS: Record<string, string> = { requested: "در انتظار بررسی", prepared: "آماده‌شده", approved: "تأییدشده", paid: "واریز شد", rejected: "رد شد", cancelled: "لغو شد" };
export const debtLimitNote = (limit: number) => `تا بدهی‌ات کمتر از ${n(limit)} تومان نشود کار جدید نمی‌گیری.`;

/** The lines of a wallet, newest first (shared with the staff wallet page). */
export function WalletLines({ lines }: { lines: Wallet["lines"] }) {
  return lines.length ? <ul className="plain ov-feed">{lines.map((l) => <li key={l.id}>
    <span>{WALLET_REASON[l.reason] ?? l.reason}{l.percent ? ` (${n(l.percent)}٪)` : ""}{l.requestCode ? <> · <span className="mono">{l.requestCode}</span></> : null}
      {l.waitingFor === "repayment" ? <span className="muted small"> · در انتظار تسویهٔ یک بدهی دیگر با شرکت</span> : l.waiting && l.availableAt ? <span className="muted small"> · در انتظار تا {faDate(l.availableAt)}</span> : null}</span>
    <span className="nw">{l.change > 0 ? "+" : "−"}{n(Math.abs(l.change))} · <span className="muted small">{faDate(l.at)}</span></span>
  </li>)}</ul> : <p className="muted">هنوز چیزی در کیف پولت نیست.</p>;
}

/** «کیف پول من»: earnings, debt, bank account and withdrawals (claude/Poshtiban_PC_Technician_Pay_Design.md §11). */
export function TechnicianWallet() {
  const [w, setW] = useState<Wallet | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sh, setSh] = useState({ sheba: "", holder: "" });
  const [amount, setAmount] = useState("");
  const save = useAction(), pay = useAction();
  const load = useCallback(() => { api<Wallet>("/api/technician/wallet").then(setW).catch(setError); }, []);
  useEffect(load, [load]);

  const saveSheba = () => void save.run(async () => {
    await api("/api/technician/wallet/sheba", { method: "PUT", json: { sheba: latinDigits(sh.sheba).replace(/\s/g, "").toUpperCase(), holder: sh.holder.trim() } });
    setSh({ sheba: "", holder: "" });
    load();
  });
  const withdraw = () => void pay.run(async () => {
    await api("/api/technician/wallet/withdrawals", { method: "POST", json: { amountToman: Number(latinDigits(amount).replace(/[,٬\s]/g, "")) } });
    setAmount("");
    load();
  });
  const cancel = (id: string) => void pay.run(async () => { await api(`/api/technician/wallet/withdrawals/${id}/cancel`, { method: "POST", json: {} }); load(); });

  return (
    <main className="read">
      <h1>کیف پول من</h1>
      <ErrorNote error={error} />
      {w && <>
        <div className="tiles">
          <div className="card tile"><strong className="tile-n">{n(Math.max(0, w.available))}</strong><span>قابل برداشت</span></div>
          <div className="card tile"><strong className="tile-n">{n(w.waiting)}</strong><span>در انتظار</span><span className="muted small">بعد از {n(w.disputeHours ?? 48)} ساعت فرصت اعتراض مشتری</span></div>
          {w.owed > 0 && <div className="card tile"><strong className="tile-n">{n(w.owed)}</strong><span>بدهی به شرکت</span></div>}
        </div>
        {w.owed > w.debtLimitToman && <div className="note warn">{debtLimitNote(w.debtLimitToman)}</div>}

        <section className="card">
          <h2><Icon name="list" />برداشت</h2>
          {w.payout ? <p>درخواست برداشت {n(w.payout.amountToman)} تومان: {PAYOUT_STATUS[w.payout.status] ?? w.payout.status}
            {w.payout.status === "requested" && <> <button type="button" className="btn-ghost" disabled={pay.busy} onClick={() => cancel(w.payout!.id)}>لغو</button></>}</p>
          : <>
            <p className="muted small">حداقل {n(w.minWithdrawalToman)} تومان. پول به حساب ثبت‌شده‌ات واریز می‌شود{w.sheba ? ` (شبای …${faDigits(w.sheba.last4)})` : ""}.</p>
            <label className="field"><span>مبلغ (تومان)</span><input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
            <button type="button" className="btn btn-primary" disabled={pay.busy} onClick={withdraw}>درخواست برداشت</button>
          </>}
          <ErrorNote error={pay.error} />
        </section>

        <section className="card">
          <h2>حساب بانکی</h2>
          {w.sheba && <p className="small">شبای …{faDigits(w.sheba.last4)} به نام {w.sheba.holder}</p>}
          <p className="muted small">بعد از تغییر شبا، تا {n(w.shebaWaitDays ?? 7)} روز نمی‌توانی برداشت کنی.</p>
          <label className="field"><span>شماره شبا</span><input dir="ltr" placeholder="IR…" value={sh.sheba} onChange={(e) => setSh({ ...sh, sheba: e.target.value })} /></label>
          <label className="field"><span>نام صاحب حساب</span><input value={sh.holder} onChange={(e) => setSh({ ...sh, holder: e.target.value })} /></label>
          <button type="button" className="btn-ghost" disabled={save.busy} onClick={saveSheba}>ذخیره</button>
          <FreshError error={save.error} />
        </section>

        <section className="card">
          <h2>ریز حساب</h2>
          <WalletLines lines={w.lines} />
        </section>
      </>}
    </main>
  );
}
