import { useEffect, useRef, useState } from "react";
import { api, jalaliDateTimeToIso } from "../api";
import { ErrorNote, JalaliDateTime, useAction } from "./ui";

export interface Visit { id: string; code: string; home: boolean; assigned: boolean; hasTime: boolean; address: string | null; neighbourhood?: string | null; homeOfferedAt?: string | null }

/** Later changes of an in-person request (services design §7), for its technician (`base` /api/requests) and the city lead (/api/admin/onsite). Only the customer can turn an office visit into a home visit, because it costs them. */
export function VisitChanges({ v, base, own, reload }: { v: Visit; base: string; own?: boolean; reload: () => unknown }) {
  const act = useAction();
  const [open, setOpen] = useState<"office" | "address" | null>(null);
  const [when, setWhen] = useState({ date: "", time: "" });
  const [f, setF] = useState({ address: "", neighbourhood: "" });
  const [told, setTold] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) panel.current?.querySelector<HTMLElement>("select, input")?.focus(); }, [open]); // the form opens inline, as on the city lead's page
  const iso = jalaliDateTimeToIso(when.date, when.time);
  const post = (what: string, json: object = {}, after?: () => void) => void act.run(async () => { await api(`${base}/${v.id}/${what}`, { method: "POST", json }); setOpen(null); after?.(); await reload(); });
  const show = (what: "office" | "address") => { act.setError(null); setWhen({ date: "", time: "" }); setF({ address: v.address ?? "", neighbourhood: v.neighbourhood ?? "" }); setOpen(what); };
  const button = (label: string, onClick: () => void, expanded?: boolean) => <button type="button" className="btn-ghost" aria-expanded={expanded} aria-label={`${label}: ${v.code}`} disabled={act.busy} onClick={onClick}>{label}</button>;
  if (!v.home && !v.assigned) return null;
  return <div className="visit-changes">
    <div className="row-actions">
      {v.home && v.assigned && button("تغییر به مراجعه به دفتر", () => show("office"), open === "office")}
      {v.home && button("اصلاح نشانی", () => show("address"), open === "address")}
      {!v.home && !v.homeOfferedAt && button("پیشنهاد آمدن کارشناس", () => post("offer-home"))}
      {own && v.hasTime && !told && button("نمی‌توانم بروم", () => post("cannot-go", {}, () => setTold(true)))}
    </div>
    {!v.home && v.homeOfferedAt && <p className="small" role="status">آمدن کارشناس پیشنهاد شده؛ منتظر جواب مشتری در صفحهٔ درخواستش است.</p>}
    {told && <p className="small" role="status">به مدیر ویزیت‌ها خبر دادیم. تا وقتی کارشناس عوض نشده، این ویزیت با توست.</p>}
    {open && <div className="action-panel" ref={panel} role="group" aria-label={open === "office" ? "تغییر به مراجعه به دفتر" : "اصلاح نشانی"}>
      {open === "office" ? <>
        <p className="small">اول با مشتری هماهنگ کن. اگر هزینهٔ آمدن نگه داشته شده، به مشتری برمی‌گردد.</p>
        <JalaliDateTime what="نوبت دفتر" required date={when.date} time={when.time} onChange={setWhen} />
      </> : <>
        <label className="field"><span>محله</span><input type="text" required minLength={2} maxLength={60} value={f.neighbourhood} onChange={(e) => setF({ ...f, neighbourhood: e.target.value })} /></label>
        <label className="field"><span>نشانی</span><textarea required minLength={5} maxLength={300} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></label>
      </>}
      <div className="row-actions">
        {open === "office" ? <button type="button" className="btn-primary" disabled={act.busy || !iso} onClick={() => post("to-office", { at: new Date(iso!).toISOString() })}>ثبت</button>
          : <button type="button" className="btn-primary" disabled={act.busy || f.address.trim().length < 5 || f.neighbourhood.trim().length < 2} onClick={() => post("address", { address: f.address.trim(), neighbourhood: f.neighbourhood.trim() })}>ثبت</button>}
        <button type="button" className="btn-ghost" onClick={() => setOpen(null)}>انصراف</button>
      </div>
    </div>}
    <ErrorNote error={act.error} />
  </div>;
}
