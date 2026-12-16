import { useCallback, useEffect, useState } from "react";
import { api, faDate, faDigits } from "../api";
import { ErrorNote, useAction } from "../components/ui";
import { usePermissions, useSession } from "../session";

/** Finance and billing pages (design: claude/Poshtiban_PC_Credits_Payments_Design.md §13). Draft wording. */
const n = (v: number) => v.toLocaleString("fa-IR");
const PAY_STATUS: Record<string, string> = { created: "ساخته شد", pending: "در انتظار", paid: "پرداخت شد", failed: "ناموفق", cancelled: "لغو شد", expired: "منقضی" };
const CO_STATUS: Record<string, string> = { requested: "درخواست شده", prepared: "آماده‌شده", approved: "تأییدشده", paid: "واریز شد", rejected: "رد شد", cancelled: "لغو شد" };
const ADJ_KIND: Record<string, string> = { goodwill: "هدیه / جبران", refund: "بازگشت اعتبار" };
const SOURCE: Record<string, string> = { purchase: "خرید", refund: "بازگشتی", goodwill: "هدیه", welcome: "خوش‌آمد" };

function useList<T>(url: string) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => { api<T[]>(url).then(setRows).catch(setError); }, [url]);
  useEffect(load, [load]);
  return { rows, error, load };
}

export function AdminPayments() {
  const [status, setStatus] = useState("");
  const { rows, error } = useList<{ id: string; credits: number; amountToman: number; status: string; createdAt: string; refId: string | null; customerName: string | null; customerPhone: string | null }>(`/api/admin/payments${status ? `?status=${status}` : ""}`);
  return <main className="wide">
    <h1>پرداخت‌ها</h1>
    <label className="field"><span>وضعیت</span><select value={status} onChange={(e) => setStatus(e.target.value)}>
      <option value="">همه</option>{Object.entries(PAY_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    <ErrorNote error={error} />
    {rows && (rows.length ? <ul className="plain">{rows.map((p) => <li key={p.id} className="card onsite-row">
      <p><strong>{n(p.credits)} اعتبار</strong> · {n(p.amountToman)} تومان · {PAY_STATUS[p.status] ?? p.status}</p>
      <p className="muted small"><span className="user-text">{p.customerName ? faDigits(p.customerName) : "—"}</span> · {p.customerPhone ? faDigits(p.customerPhone) : "—"} · {faDate(p.createdAt)}{p.refId && <> · کد پیگیری <span className="mono">{p.refId}</span></>}</p>
    </li>)}</ul> : <p className="muted">پرداختی نیست.</p>)}
  </main>;
}

interface Detail { id: string; name: string; phone: string | null; available: number; cashable: number; held: number;
  lots: { id: string; source: string; credits: number; remaining: number; tomanPerCredit: number; expiresAt: string; createdAt: string }[] }

export function AdminCredits() {
  const { can } = usePermissions();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: string; name: string; phone: string | null; available: number }[]>([]);
  const [d, setD] = useState<Detail | null>(null);
  const [form, setForm] = useState({ kind: "goodwill", sourceLotId: "", credits: "", reason: "" });
  const [done, setDone] = useState(false);
  const act = useAction();
  useEffect(() => {
    if (q.trim().length < 3) { setFound([]); return; }
    const t = setTimeout(() => { api<typeof found>(`/api/admin/credits?q=${encodeURIComponent(q.trim())}`).then(setFound).catch(() => setFound([])); }, 300);
    return () => clearTimeout(t);
  }, [q]);
  const open = (id: string) => { setDone(false); api<Detail>(`/api/admin/credits/${id}`).then(setD).catch(() => setD(null)); };
  const submit = () => void act.run(async () => {
    if (!d) return;
    await api("/api/admin/adjustments", { method: "POST", json: { userId: d.id, kind: form.kind, credits: Number(form.credits), reason: form.reason,
      ...(form.kind === "refund" ? { sourceLotId: form.sourceLotId } : {}) } });
    setForm({ kind: "goodwill", sourceLotId: "", credits: "", reason: "" });
    setDone(true);
  });
  const purchases = d?.lots.filter((l) => l.source === "purchase") ?? [];
  return <main className="wide">
    <h1>اعتبار مشتری‌ها</h1>
    <label className="field"><span>جست‌وجوی مشتری (نام یا شماره)</span><input value={q} onChange={(e) => setQ(e.target.value)} /></label>
    {found.length > 0 && <ul className="plain row-actions">{found.map((f) => <li key={f.id}><button type="button" className="btn-ghost" onClick={() => open(f.id)}>
      {faDigits(f.name)} · {f.phone ? faDigits(f.phone) : "—"} · {n(f.available)} اعتبار</button></li>)}</ul>}
    {d && <section className="card">
      <h2><span className="user-text">{faDigits(d.name)}</span></h2>
      <p>قابل استفاده {n(d.available)} · قابل برداشت {n(d.cashable)} · در انتظار برداشت {n(d.held)}</p>
      <ul className="plain ov-feed">{d.lots.map((l) => <li key={l.id}><span>{SOURCE[l.source] ?? l.source} · {n(l.credits)} اعتبار · {n(l.tomanPerCredit)} تومان/اعتبار</span>
        <span className="muted small nw">مانده {n(l.remaining)} · تا {faDate(l.expiresAt)}</span></li>)}</ul>
      {can("adjustments.prepare") && <>
        <h3>اصلاح اعتبار</h3>
        <label className="field"><span>نوع</span><select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
          {Object.entries(ADJ_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {form.kind === "refund" && <label className="field"><span>خرید مبدأ</span><select value={form.sourceLotId} onChange={(e) => setForm({ ...form, sourceLotId: e.target.value })}>
          <option value="">انتخاب کن</option>{purchases.map((l) => <option key={l.id} value={l.id}>{n(l.credits)} اعتبار · {faDate(l.createdAt)} · {n(l.tomanPerCredit)} تومان</option>)}</select></label>}
        <label className="field"><span>تعداد اعتبار</span><input inputMode="numeric" value={form.credits} onChange={(e) => setForm({ ...form, credits: e.target.value.replace(/[^\d]/g, "") })} /></label>
        <label className="field"><span>دلیل</span><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} maxLength={500} /></label>
        <ErrorNote error={act.error} />
        {done && <p className="note ok" role="status">ثبت شد و منتظر تأیید مدیر مالی است.</p>}
        <button type="button" className="btn btn-primary" disabled={act.busy || !form.credits || (form.kind === "refund" && !form.sourceLotId)} onClick={submit}>ثبت برای تأیید</button>
      </>}
    </section>}
  </main>;
}

export function AdminAdjustments() {
  const { can } = usePermissions();
  const { me } = useSession();
  const { rows, error, load } = useList<{ id: string; kind: string; credits: number; reason: string; status: string; preparedBy: string; createdAt: string }>("/api/admin/adjustments?status=prepared");
  const act = useAction();
  const [reject, setReject] = useState<{ id: string; reason: string } | null>(null);
  const approve = (id: string) => void act.run(async () => { await api(`/api/admin/adjustments/${id}/approve`, { method: "POST", json: {} }); load(); });
  const doReject = () => void act.run(async () => { if (!reject) return; await api(`/api/admin/adjustments/${reject.id}/reject`, { method: "POST", json: { reason: reject.reason } }); setReject(null); load(); });
  return <main className="wide">
    <h1>اصلاح‌های اعتبار</h1>
    <ErrorNote error={error ?? act.error} />
    {rows && (rows.length ? <ul className="plain">{rows.map((a) => <li key={a.id} className="card onsite-row">
      <p><strong>{ADJ_KIND[a.kind] ?? a.kind}</strong> · {n(a.credits)} اعتبار · {faDate(a.createdAt)}</p>
      <p className="user-text">{a.reason}</p>
      {can("adjustments.approve") && <div className="row-actions">
        {a.preparedBy !== me?.id ? <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => approve(a.id)}>تأیید</button>
          : <span className="muted small">خودت ثبتش کرده‌ای؛ کس دیگری باید تأیید کند.</span>}
        <button type="button" className="btn-ghost" onClick={() => setReject({ id: a.id, reason: "" })}>رد</button>
      </div>}
      {reject?.id === a.id && <div className="onsite-panel">
        <label className="field"><span>دلیل رد</span><input value={reject.reason} onChange={(e) => setReject({ ...reject, reason: e.target.value })} /></label>
        <button type="button" className="btn btn-primary" disabled={act.busy} onClick={doReject}>رد</button>
      </div>}
    </li>)}</ul> : <p className="muted">موردی منتظر تأیید نیست.</p>)}
  </main>;
}

interface Co { id: string; credits: number; amountToman: number; sheba: string; holderName: string; status: string; preparedBy: string | null; approvedBy: string | null;
  customerName: string | null; customerPhone: string | null; createdAt: string; bankRef?: string | null }

export function AdminCashouts() {
  const { can } = usePermissions();
  const { me } = useSession();
  const { rows, error, load } = useList<Co>("/api/admin/cashouts");
  const act = useAction();
  const [bankRef, setBankRef] = useState<Record<string, string>>({});
  const [reject, setReject] = useState<{ id: string; reason: string } | null>(null);
  const post = (id: string, step: string, json: object = {}) => void act.run(async () => { await api(`/api/admin/cashouts/${id}/${step}`, { method: "POST", json }); setReject(null); load(); });
  const openOnes = (rows ?? []).filter((c) => ["requested", "prepared", "approved"].includes(c.status));
  const closed = (rows ?? []).filter((c) => !["requested", "prepared", "approved"].includes(c.status));
  const item = (c: Co) => <li key={c.id} className="card onsite-row">
    <p><strong>{n(c.credits)} اعتبار · {n(c.amountToman)} تومان</strong> · {CO_STATUS[c.status] ?? c.status}</p>
    <p><span dir="ltr" className="mono">{c.sheba}</span> · <span className="user-text">{c.holderName}</span></p>
    <p className="muted small"><span className="user-text">{c.customerName ? faDigits(c.customerName) : "—"}</span> · {c.customerPhone ? faDigits(c.customerPhone) : "—"} · {faDate(c.createdAt)}</p>
    {["requested", "prepared", "approved"].includes(c.status) && <div className="row-actions">
      {c.status === "requested" && can("cashouts.prepare") && <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => post(c.id, "prepare")}>آماده‌سازی</button>}
      {c.status === "prepared" && can("cashouts.approve") && (c.preparedBy !== me?.id
        ? <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => post(c.id, "approve")}>تأیید</button>
        : <span className="muted small">خودت آماده‌اش کرده‌ای؛ کس دیگری باید تأیید کند.</span>)}
      {c.status === "approved" && can("cashouts.mark_paid") && (c.approvedBy !== me?.id ? <>
        <label className="field"><span>شمارهٔ پیگیری بانک</span><input dir="ltr" value={bankRef[c.id] ?? ""} onChange={(e) => setBankRef({ ...bankRef, [c.id]: e.target.value })} /></label>
        <button type="button" className="btn btn-primary" disabled={act.busy || (bankRef[c.id] ?? "").trim().length < 3} onClick={() => post(c.id, "paid", { bankRef: bankRef[c.id].trim() })}>ثبت واریز</button>
      </> : <span className="muted small">خودت تأییدش کرده‌ای؛ کس دیگری باید واریز را ثبت کند.</span>)}
      {(can("cashouts.prepare") || can("cashouts.approve")) && <button type="button" className="btn-ghost" onClick={() => setReject({ id: c.id, reason: "" })}>رد</button>}
    </div>}
    {reject?.id === c.id && <div className="onsite-panel">
      <label className="field"><span>دلیل رد</span><input value={reject.reason} onChange={(e) => setReject({ ...reject, reason: e.target.value })} /></label>
      <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => post(c.id, "reject", { reason: reject.reason })}>رد و برگرداندن اعتبار</button>
    </div>}
  </li>;
  return <main className="wide">
    <h1>برداشت‌ها</h1>
    <ErrorNote error={error ?? act.error} />
    {rows && <>
      {openOnes.length ? <ul className="plain">{openOnes.map(item)}</ul> : <p className="muted">برداشت بازی نیست.</p>}
      {closed.length > 0 && <details><summary>بسته‌شده‌ها</summary><ul className="plain">{closed.map(item)}</ul></details>}
    </>}
  </main>;
}
