import { useCallback, useEffect, useState } from "react";
import { api, faDate, faDigits, latinDigits } from "../api";
import { STATUS } from "../fa";
import { ErrorNote, useAction } from "../components/ui";
import { usePermissions, useSession } from "../session";
import { PAYOUT_STATUS, type Wallet, WalletLines } from "./TechnicianWallet";

/** Finance and billing pages (design: claude/Poshtiban_PC_Credits_Payments_Design.md §13). Draft wording. */
const n = (v: number) => v.toLocaleString("fa-IR");
const PAY_STATUS: Record<string, string> = { created: "ساخته شد", pending: "در انتظار", paid: "پرداخت شد", failed: "ناموفق", cancelled: "لغو شد", expired: "منقضی" };
const CO_STATUS: Record<string, string> = { requested: "درخواست شده", prepared: "آماده‌شده", approved: "تأییدشده", paid: "واریز شد", rejected: "رد شد", cancelled: "لغو شد" };
const ADJ_KIND: Record<string, string> = { goodwill: "هدیه / جبران", refund: "بازگشت اعتبار" };
const SOURCE: Record<string, string> = { purchase: "خرید", refund: "بازگشتی", goodwill: "هدیه", welcome: "خوش‌آمد" };

function useList<T>(url: string) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [take, setTake] = useState(200); // the server's own first page
  const load = useCallback(() => { api<T[]>(take > 200 ? `${url}${url.includes("?") ? "&" : "?"}take=${take}` : url).then(setRows).catch(setError); }, [url, take]);
  useEffect(load, [load]);
  /** For the lists that take `?take=`: a full page may have more behind it. */
  const more = rows && rows.length >= take ? <p><button type="button" className="btn-ghost" onClick={() => setTake(take + 200)}>بیشتر</button></p> : null;
  return { rows, error, load, more };
}

export function AdminPayments() {
  const [status, setStatus] = useState("");
  const { rows, error, more } = useList<{ id: string; credits: number; amountToman: number; status: string; createdAt: string; refId: string | null; customerName: string | null; customerPhone: string | null; plan?: string | null }>(`/api/admin/payments${status ? `?status=${status}` : ""}`);
  return <main className="wide">
    <h1>پرداخت‌ها</h1>
    <label className="field"><span>وضعیت</span><select value={status} onChange={(e) => setStatus(e.target.value)}>
      <option value="">همه</option>{Object.entries(PAY_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    <ErrorNote error={error} />
    {rows && (rows.length ? <ul className="plain">{rows.map((p) => <li key={p.id} className="card onsite-row">
      <p><strong>{p.plan ? `طرح ${PLAN_NAME[p.plan] ?? p.plan} · ` : ""}{n(p.credits)} اعتبار</strong> · {n(p.amountToman)} تومان · {PAY_STATUS[p.status] ?? p.status}</p>
      <p className="muted small"><span className="user-text">{p.customerName ? faDigits(p.customerName) : "—"}</span> · {p.customerPhone ? faDigits(p.customerPhone) : "—"} · {faDate(p.createdAt)}{p.refId && <> · کد پیگیری <span className="mono">{p.refId}</span></>}</p>
    </li>)}</ul> : <p className="muted">پرداختی نیست.</p>)}
    {more}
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
    const t = setTimeout(() => { api<typeof found>("/api/admin/credits/search", { method: "POST", json: { q: q.trim() } }).then(setFound).catch(() => setFound([])); }, 300);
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
    <label className="field"><span>جست‌وجوی مشتری (نام یا شمارهٔ کامل موبایل)</span><input value={q} onChange={(e) => setQ(e.target.value)} /></label>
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
  const { rows, error, load } = useList<{ id: string; kind: string; credits: number; reason: string; status: string; preparedBy: string; createdAt: string; maxCostToman?: number | null }>("/api/admin/adjustments?status=prepared");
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
      {!!a.maxCostToman && <p className="muted small">هزینه برای شرکت: تا {n(a.maxCostToman)} تومان (سهم کارشناس از کاری که با این هدیه پرداخت شود)</p>}
      {can("adjustments.approve") && <div className="row-actions">
        {(a.preparedBy !== me?.id || me?.isOwner) ? <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => approve(a.id)}>تأیید</button>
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
  const { rows, error, load, more } = useList<Co>("/api/admin/cashouts");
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
      {c.status === "prepared" && can("cashouts.approve") && ((c.preparedBy !== me?.id || me?.isOwner)
        ? <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => post(c.id, "approve")}>تأیید</button>
        : <span className="muted small">خودت آماده‌اش کرده‌ای؛ کس دیگری باید تأیید کند.</span>)}
      {c.status === "approved" && can("cashouts.mark_paid") && ((c.approvedBy !== me?.id || me?.isOwner) ? <>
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
      {more}
    </>}
  </main>;
}

/* Job money pages (claude/Poshtiban_PC_Job_Money_Design.md §7). Draft wording. */
const KIND: Record<string, string> = { remote: "از راه دور", onsite: "حضوری" };
const QUOTE_KIND: Record<string, string> = { job: "کار", visit_fee: "هزینهٔ آمدن", urgent_fee: "هزینهٔ فوری" };
export const CHARGED_BY: Record<string, string> = { customer: "تأیید مشتری", auto: "تأیید خودکار", dispute: "رد اعتراض", visit: "ویزیت", direct: "پرداخت مستقیم", urgent: "پاسخ فوری" };
const DISPUTE_STATUS: Record<string, string> = { open: "باز", approved: "پذیرفته شد", rejected: "رد شد" };
const num = (v: string) => Number(latinDigits(v.trim()));

interface Price { id: string; name: string; kind: string; credits: number; active: boolean }
export function AdminPrices() {
  const { can } = usePermissions();
  const { rows, error, load } = useList<Price>("/api/admin/prices");
  const act = useAction();
  const [edit, setEdit] = useState<{ id: string | null; name: string; kind: string; credits: string } | null>(null);
  const save = () => void act.run(async () => {
    if (!edit) return;
    const body = { name: edit.name.trim(), credits: num(edit.credits) };
    if (edit.id) await api(`/api/admin/prices/${edit.id}`, { method: "PATCH", json: body });
    else await api("/api/admin/prices", { method: "POST", json: { ...body, kind: edit.kind } });
    setEdit(null); load();
  });
  const toggle = (p: Price) => void act.run(async () => { await api(`/api/admin/prices/${p.id}`, { method: "PATCH", json: { active: !p.active } }); load(); });
  const form = edit && <div className="onsite-panel">
    <label className="field"><span>نام کار</span><input maxLength={80} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
    {!edit.id && <label className="field"><span>نوع</span><select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>
      {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>}
    <label className="field"><span>اعتبار</span><input inputMode="numeric" value={edit.credits} onChange={(e) => setEdit({ ...edit, credits: e.target.value })} /></label>
    <button type="button" className="btn btn-primary" disabled={act.busy || edit.name.trim().length < 2 || !(num(edit.credits) >= 1 && num(edit.credits) <= 3000)} onClick={save}>ذخیره</button>
  </div>;
  return <main className="wide">
    <h1>فهرست قیمت</h1>
    <ErrorNote error={error ?? act.error} />
    {can("prices.edit") && !edit && <button type="button" className="btn btn-primary" onClick={() => setEdit({ id: null, name: "", kind: "remote", credits: "" })}>افزودن کار</button>}
    {edit && !edit.id && form}
    {rows && <ul className="plain">{rows.map((p) => <li key={p.id} className="card onsite-row">
      <p><strong>{p.name}</strong> · {KIND[p.kind] ?? p.kind} · {n(p.credits)} اعتبار{!p.active && " · پنهان"}</p>
      {can("prices.edit") && <div className="row-actions">
        <button type="button" className="btn-ghost" aria-label={`ویرایش ${p.name}`} onClick={() => setEdit({ id: p.id, name: p.name, kind: p.kind, credits: String(p.credits) })}>ویرایش</button>
        <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => toggle(p)}>{p.active ? "پنهان کن" : "نمایش بده"}</button>
      </div>}
      {edit?.id === p.id && form}
    </li>)}</ul>}
  </main>;
}

interface DisputeRow { id: string; status: string; reason: string; note: string | null; createdAt: string; quoteId: string; kind: string; credits: number;
  payMethod: string | null; tomanValue: number | null; quoteStatus: string; requestCode: string; technicianName: string | null }
export function AdminDisputes() {
  const { can } = usePermissions();
  const [status, setStatus] = useState("open");
  const { rows, error, load, more } = useList<DisputeRow>(`/api/admin/disputes${status ? `?status=${status}` : ""}`);
  const act = useAction();
  const [decide, setDecide] = useState<{ id: string; to: "approve" | "reject"; note: string } | null>(null);
  const send = () => void act.run(async () => { if (!decide) return; await api(`/api/admin/disputes/${decide.id}/${decide.to}`, { method: "POST", json: { note: decide.note.trim() } }); setDecide(null); load(); });
  return <main className="wide">
    <h1>اعتراض‌ها</h1>
    <label className="field"><span>وضعیت</span><select value={status} onChange={(e) => setStatus(e.target.value)}>
      <option value="">همه</option>{Object.entries(DISPUTE_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
    <ErrorNote error={error ?? act.error} />
    {rows && (rows.length ? <ul className="plain">{rows.map((d) => <li key={d.id} className="card onsite-row">
      <p><strong className="mono">{d.requestCode}</strong> · {QUOTE_KIND[d.kind] ?? d.kind} · {n(d.credits)} اعتبار{d.tomanValue ? ` · ${n(d.tomanValue)} تومان` : ""}{d.payMethod === "direct" ? " · پرداخت مستقیم" : ""} · {DISPUTE_STATUS[d.status]}</p>
      <p className="muted small">کارشناس: <span className="user-text">{d.technicianName ?? "—"}</span> · {faDate(d.createdAt)}</p>
      <p className="user-text">{d.reason}</p>
      {d.note && <p className="small">تصمیم: <span className="user-text">{d.note}</span></p>}
      {d.status === "open" && can("disputes.decide") && <div className="row-actions">
        <button type="button" className="btn-ghost" onClick={() => setDecide({ id: d.id, to: "approve", note: "" })}>پذیرفتن</button>
        <button type="button" className="btn-ghost" onClick={() => setDecide({ id: d.id, to: "reject", note: "" })}>رد</button>
      </div>}
      {decide?.id === d.id && <div className="onsite-panel">
        <p className="small">{decide.to === "approve" ? "اعتبار به مشتری برمی‌گردد." : "کار پرداخت‌شده حساب می‌شود."}</p>
        <label className="field"><span>یادداشت تصمیم</span><input maxLength={500} value={decide.note} onChange={(e) => setDecide({ ...decide, note: e.target.value })} /></label>
        <button type="button" className="btn btn-primary" disabled={act.busy || decide.note.trim().length < 3} onClick={send}>ثبت تصمیم</button>
      </div>}
    </li>)}</ul> : <p className="muted">اعتراضی نیست.</p>)}
    {more}
  </main>;
}

interface JobRow { earningToman?: number | null; id: string; requestCode: string; kind: string; technicianId: string | null; technicianName: string | null; credits: number; tomanValue: number | null;
  offPercent: number; payMethod: string | null; chargedAt: string; chargedBy: string | null; refundedAt: string | null }
export function AdminJobs() {
  const [tech, setTech] = useState("");
  const [techs, setTechs] = useState<Map<string, string>>(new Map());
  const { rows, error } = useList<JobRow>(`/api/admin/jobs${tech ? `?technicianId=${tech}` : ""}`);
  useEffect(() => { if (rows && !tech) setTechs(new Map(rows.filter((r) => r.technicianId).map((r) => [r.technicianId!, r.technicianName ?? "—"]))); }, [rows, tech]);
  return <main className="wide">
    <h1>کارهای پرداخت‌شده</h1>
    <label className="field"><span>کارشناس</span><select value={tech} onChange={(e) => setTech(e.target.value)}>
      <option value="">همه</option>{[...techs].map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
    <ErrorNote error={error} />
    {rows && (rows.length ? <ul className="plain">{rows.map((j) => <li key={j.id} className="card onsite-row">
      <p><strong className="mono">{j.requestCode}</strong> · {QUOTE_KIND[j.kind] ?? j.kind} · {n(j.credits)} اعتبار{j.tomanValue ? ` · ${n(j.tomanValue)} تومان` : ""}{j.offPercent ? ` · ${n(j.offPercent)}٪ تخفیف` : ""}{j.refundedAt ? " · برگشت داده شد" : ""}{j.earningToman ? ` · سهم کارشناس ${n(j.earningToman)} تومان` : ""}</p>
      <p className="muted small"><span className="user-text">{j.technicianName ?? "—"}</span> · {CHARGED_BY[j.chargedBy ?? ""] ?? j.chargedBy} · {faDate(j.chargedAt)}</p>
    </li>)}</ul> : <p className="muted">کاری نیست.</p>)}
  </main>;
}

/** «کیف پول کارشناس‌ها»: every technician's wallet, owed first; finance records cash repayments (pay design §11). */
export function AdminDebts() {
  const { can } = usePermissions();
  const { rows, error, load } = useList<{ technicianId: string; name: string | null; available: number; waiting: number; owed: number }>("/api/admin/wallets");
  const act = useAction();
  const [pay, setPay] = useState<{ id: string; amount: string; bankRef: string } | null>(null);
  const [open, setOpen] = useState<{ id: string; w: Wallet | null } | null>(null);
  const send = () => void act.run(async () => {
    if (!pay) return;
    await api(`/api/admin/debts/${pay.id}/repayment`, { method: "POST", json: { amountToman: num(pay.amount), bankRef: pay.bankRef.trim() } }); setPay(null); load();
  });
  const lines = (id: string) => { setOpen({ id, w: null }); void act.run(async () => setOpen({ id, w: await api<Wallet>(`/api/admin/wallets/${id}`) })); };
  return <main className="wide">
    <h1>کیف پول کارشناس‌ها</h1>
    <p className="muted small">سهم کارشناس از کارها، بدهی کارهای نقدی و برداشت‌ها. «در انتظار» یعنی هنوز در فرصت اعتراض مشتری است.</p>
    <ErrorNote error={error ?? act.error} />
    {rows && (rows.length ? <ul className="plain">{rows.map((d) => <li key={d.technicianId} className="card onsite-row">
      <p><strong className="user-text">{d.name ?? "—"}</strong></p>
      <p className="small">{d.owed > 0 ? `بدهی ${n(d.owed)} تومان` : `قابل برداشت ${n(d.available)} تومان`} · در انتظار {n(d.waiting)} تومان</p>
      <div className="row-actions">
        <button type="button" className="btn-ghost" aria-label={`ریز حساب ${d.name ?? ""}`} onClick={() => open?.id === d.technicianId ? setOpen(null) : lines(d.technicianId)}>ریز حساب</button>
        {can("debts.record") && d.owed > 0 && <button type="button" className="btn-ghost" aria-label={`ثبت بازپرداخت ${d.name ?? ""}`} onClick={() => setPay({ id: d.technicianId, amount: "", bankRef: "" })}>ثبت بازپرداخت</button>}
      </div>
      {open?.id === d.technicianId && open.w && <div className="onsite-panel"><WalletLines lines={open.w.lines} /></div>}
      {pay?.id === d.technicianId && <div className="onsite-panel">
        <label className="field"><span>مبلغ (تومان)</span><input inputMode="numeric" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></label>
        <label className="field"><span>کد پیگیری بانک</span><input dir="ltr" maxLength={40} value={pay.bankRef} onChange={(e) => setPay({ ...pay, bankRef: e.target.value })} /></label>
        <button type="button" className="btn btn-primary" disabled={act.busy || !(num(pay.amount) >= Math.min(1000, d.owed)) || pay.bankRef.trim().length < 4} onClick={send}>ثبت</button>
      </div>}
    </li>)}</ul> : <p className="muted">هنوز کیف پولی نیست.</p>)}
  </main>;
}

interface Payout { id: string; technicianId: string; technicianName: string | null; technicianStatus?: string | null; amountToman: number; sheba: string; shebaHolder: string; status: string;
  preparedBy: string | null; approvedBy: string | null; createdAt: string }
/** «برداشت کارشناس‌ها»: billing prepares, finance approves, billing records the bank transfer (pay design §9 rule 10). */
export function AdminPayouts() {
  const { can } = usePermissions();
  const { me } = useSession();
  const { rows, error, load, more } = useList<Payout>("/api/admin/payouts");
  const act = useAction();
  const [bankRef, setBankRef] = useState<Record<string, string>>({});
  const [reject, setReject] = useState<{ id: string; reason: string } | null>(null);
  const post = (id: string, step: string, json: object = {}) => void act.run(async () => { await api(`/api/admin/payouts/${id}/${step}`, { method: "POST", json }); setReject(null); load(); });
  const isOpen = (p: Payout) => ["requested", "prepared", "approved"].includes(p.status);
  const item = (p: Payout) => <li key={p.id} className="card onsite-row">
    <p><strong>{n(p.amountToman)} تومان</strong> · {PAYOUT_STATUS[p.status] ?? p.status}</p>
    <p><span dir="ltr" className="mono">{p.sheba}</span> · <span className="user-text">{p.shebaHolder}</span></p>
    <p className="muted small"><span className="user-text">{p.technicianName ?? "—"}</span> · {faDate(p.createdAt)}</p>
    {(p.technicianStatus === "suspended" || p.technicianStatus === "revoked") && <p><span className="badge warn">{STATUS[p.technicianStatus]}</span></p>}
    {isOpen(p) && <div className="row-actions">
      {p.status === "requested" && can("payouts.prepare") && <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => post(p.id, "prepare")}>آماده‌سازی</button>}
      {p.status === "prepared" && can("payouts.approve") && ((p.preparedBy !== me?.id || me?.isOwner)
        ? <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => post(p.id, "approve")}>تأیید</button>
        : <span className="muted small">خودت آماده‌اش کرده‌ای؛ کس دیگری باید تأیید کند.</span>)}
      {p.status === "approved" && can("payouts.mark_paid") && ((p.approvedBy !== me?.id || me?.isOwner) ? <>
        <label className="field"><span>شمارهٔ پیگیری بانک</span><input dir="ltr" maxLength={40} value={bankRef[p.id] ?? ""} onChange={(e) => setBankRef({ ...bankRef, [p.id]: e.target.value })} /></label>
        <button type="button" className="btn btn-primary" disabled={act.busy || (bankRef[p.id] ?? "").trim().length < 4} onClick={() => post(p.id, "paid", { bankRef: bankRef[p.id].trim() })}>ثبت واریز</button>
      </> : <span className="muted small">خودت تأییدش کرده‌ای؛ کس دیگری باید واریز را ثبت کند.</span>)}
      {(can("payouts.approve") || (can("payouts.prepare") && p.status !== "approved")) && <button type="button" className="btn-ghost" onClick={() => setReject({ id: p.id, reason: "" })}>رد</button>}
    </div>}
    {reject?.id === p.id && <div className="onsite-panel">
      <label className="field"><span>دلیل رد</span><input value={reject.reason} onChange={(e) => setReject({ ...reject, reason: e.target.value })} /></label>
      <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => post(p.id, "reject", { reason: reject.reason })}>رد و برگرداندن به کیف پول</button>
    </div>}
  </li>;
  const openOnes = (rows ?? []).filter(isOpen), closed = (rows ?? []).filter((p) => !isOpen(p));
  return <main className="wide">
    <h1>برداشت کارشناس‌ها</h1>
    <ErrorNote error={error ?? act.error} />
    {rows && <>
      {openOnes.length ? <ul className="plain">{openOnes.map(item)}</ul> : <p className="muted">برداشت بازی نیست.</p>}
      {closed.length > 0 && <details><summary>بسته‌شده‌ها</summary><ul className="plain">{closed.map(item)}</ul></details>}
      {more}
    </>}
  </main>;
}

const PLAN_NAME: Record<string, string> = { home: "خانگی", office: "دفتر" };
/** «اشتراک‌ها»: who is subscribed and until when (plans design §11). Read-only. */
export function AdminSubscriptions() {
  const [state, setState] = useState("active");
  const { rows, error } = useList<{ userId: string; name: string | null; phone: string | null; plan: string; endsAt: string; paidAheadMonths: number;
    priorityUsed: number; priorityLimit: number; deviceCount: number }>(`/api/admin/subscriptions?state=${state}`);
  return <main className="wide">
    <h1>اشتراک‌ها</h1>
    <label className="field"><span>وضعیت</span><select value={state} onChange={(e) => setState(e.target.value)}>
      <option value="active">فعال</option><option value="ending">رو به پایان</option><option value="ended">تمام‌شده</option>
    </select></label>
    <ErrorNote error={error} />
    {rows && (rows.length ? <ul className="plain">{rows.map((r) => <li key={r.userId} className="card onsite-row">
      <p><strong className="user-text">{r.name ?? "—"}</strong> · <span dir="ltr">{faDigits(r.phone ?? "")}</span> · طرح {PLAN_NAME[r.plan] ?? r.plan}</p>
      <p className="muted small">تا {faDate(r.endsAt)}{r.paidAheadMonths ? ` · ${n(r.paidAheadMonths)} ماه پیش‌پرداخت` : ""} · اولویت {n(r.priorityUsed)} از {n(r.priorityLimit)} · {n(r.deviceCount)} رایانه</p>
    </li>)}</ul> : <p className="muted">اشتراکی نیست.</p>)}
  </main>;
}
