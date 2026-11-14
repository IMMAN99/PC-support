import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, faDate } from "../api";
import { APPOINTMENT, CONTACT, REQUEST_STATUS, REQUEST_TOOL, REQUEST_TYPE, SAMPLE_LABEL } from "../fa";
import { Card, ErrorNote, Icon, StatusBadge, useAction, useConfirm } from "./ui";

interface Detail {
  id: string; code: string; type: string; status: string; category: string; os: string | null; tool: string | null; description: string;
  customerName: string | null; customerPhone: string | null; contactMethod: string | null; preferredDate: string | null; preferredSlot: string | null;
  visitChoice: string | null; address: string | null; escalationNote: string | null; appointmentKind: string | null; appointmentAt: string | null;
  appointmentNote: string | null; publicNote: string | null; closingNote: string | null; waitingSince: string | null; isSample: boolean;
  createdAt: string; assignee: { id: string; name: string } | null;
  events: { id: string; fromStatus: string | null; toStatus: string; note: string | null; createdAt: string; byCustomer?: boolean }[];
  customerDevices?: { id: string; label: string; os: string | null; tool: string; remoteId: string | null }[];
  /** Admins only: the customer's username as typed. */
  customerUsername?: string | null;
}

/** Request detail for the assignee (role "technician") or an admin. The server checks both cases. */
export function RequestDetail({ role }: { role: "technician" | "admin" }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [d, setD] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const [more, setMore] = useState(false);
  const [note, setNote] = useState("");
  const [publicNote, setPublicNote] = useState("");
  const [appt, setAppt] = useState({ kind: "office", at: "" });
  const [techs, setTechs] = useState<{ id: string; name: string; isSenior: boolean; busy: boolean }[]>([]);
  const [techId, setTechId] = useState("");
  const load = useCallback(() => api<Detail>(`/api/requests/${id}`).then((x) => { setD(x); setPublicNote(x.publicNote ?? ""); }).catch(setLoadError), [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (role === "admin") api<typeof techs>("/api/admin/technicians").then(setTechs).catch(() => {}); }, [role]);
  // P1: on phones the work buttons are a fixed bar; the page keeps that much room at the bottom so the bar covers nothing.
  const actionsRef = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const main = el.closest("main");
    const ro = new ResizeObserver(() => main?.style.setProperty("--actions-h", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (loadError) return <main><ErrorNote error={loadError} /><Link to={role === "admin" ? "/admin/requests" : "/technician"}>بازگشت</Link></main>;
  if (!d) return <main><p className="muted">در حال بارگذاری…</p></main>;

  const doMove = (to: string, extra: Record<string, unknown> = {}) => act.run(async () => {
    await api(`/api/requests/${d.id}/move`, { method: "POST", json: { to, note: note || undefined, publicNote, ...extra } });
    setNote(""); await load();
  });
  const post = (path: string, json: unknown = {}, after?: () => void) => act.run(async () => {
    await api(path, { method: "POST", json }); setNote(""); after ? after() : await load();
  });
  const s = d.status;
  const isTech = role === "technician";
  const back = isTech ? "/technician" : "/admin/requests";

  const working = !["resolved", "cancelled"].includes(s);
  return (
    <main className={working ? "has-actions" : undefined}>
      <p className="small"><Link to={back}>→ بازگشت</Link></p>
      <div className="spread">
        <h1><span className="mono">{d.code}</span> · {REQUEST_TYPE[d.type]}</h1>
        <span className="row">{d.isSample && <span className="badge warn">{SAMPLE_LABEL}</span>}<StatusBadge domain="request" status={s} /></span>
      </div>
      <ErrorNote error={act.error} />
      <div className="grid2">
        <Card title="مشتری" icon="user">
          <p className="user-text">{d.customerName ?? "—"}</p>
          {role === "admin" && d.customerUsername && <p className="small">نام کاربری: <span dir="ltr">{d.customerUsername}</span></p>}
          {d.customerPhone && <p><a href={`tel:${d.customerPhone}`} className="mono">{d.customerPhone}</a></p>}
          {d.contactMethod && <p className="small">روش تماس دلخواه: {CONTACT[d.contactMethod]}</p>}
          {d.address && <p className="small">نشانی: {d.address}</p>}
          {!!d.customerDevices?.length && <>
            <h3>دستگاه‌های ثبت‌شده</h3>
            <ul className="small">{d.customerDevices.map((x) => <li key={x.id}>{[x.label, x.os, REQUEST_TOOL[x.tool] ?? x.tool].filter(Boolean).join(" · ")}
              {x.remoteId && <> · <span className="mono">{x.remoteId}</span></>}</li>)}</ul>
          </>}
          <p className="muted small">این اطلاعات فقط برای کارشناسِ این درخواست و مدیرها نمایش داده می‌شود و هر بار دیدنش ثبت می‌شود.</p>
        </Card>
        <Card title="مشکل" icon="wrench">
          <p><strong>{d.category}</strong></p>
          <p className="user-text">{d.description || "—"}</p>
          {d.os && <p className="small">سیستم‌عامل: {d.os}</p>}
          {d.tool && <p className="small">برنامهٔ اتصال: {REQUEST_TOOL[d.tool] ?? d.tool}</p>}
          {d.type === "onsite" && <p className="small">زمان پیشنهادی مشتری: {d.preferredDate ?? "—"} {d.preferredSlot ?? ""} · {d.visitChoice === "visit" ? "مراجعهٔ کارشناس" : "آوردن به دفتر"}</p>}
          {d.escalationNote && <div className="note warn">ارجاع: {d.escalationNote}</div>}
          {d.appointmentAt && <div className="note ok">{APPOINTMENT[d.appointmentKind ?? "office"]} · {faDate(d.appointmentAt)} {d.appointmentNote && `· ${d.appointmentNote}`}</div>}
          <p className="muted small">ثبت: {faDate(d.createdAt)} {d.assignee && `· کارشناس: ${d.assignee.name}`}</p>
        </Card>
      </div>

      {working && (
        <Card title="کار روی درخواست" icon="list">
          {d.type === "remote" && isTech && s !== "new" && <div className="note warn small">قبل از اتصال اجازهٔ مشتری را بگیر. شناسه و کد یک‌بارمصرف را فقط از خود مشتری بگیر و هیچ رمزی از او نخواه.</div>}
          <label className="field"><span>یادداشت (برای ارجاع، پایان یا لغو لازم است؛ داخلی)</span>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <label className="field"><span>یادداشت برای مشتری (در صفحهٔ پیگیری دیده می‌شود)</span>
            <input type="text" maxLength={500} value={publicNote} onChange={(e) => setPublicNote(e.target.value)} /></label>
          <div className="row actions" ref={actionsRef}>
            <div className="actions-main">
              {isTech && s === "assigned" && <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void doMove("in_progress")}>شروع کار</button>}
              {isTech && s === "waiting_customer" && <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void doMove("in_progress")}>ادامهٔ کار</button>}
              {["in_progress", "waiting_customer", "appointment_scheduled"].includes(s) &&
                <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void doMove("resolved")}>تمام شد</button>}
              <button type="button" className="btn-ghost more-btn" aria-expanded={more} aria-controls="actionsMore" onClick={() => setMore((o) => !o)}><Icon name="more" />بیشتر</button>
            </div>
            <div id="actionsMore" className="actions-more" data-open={more}>
              {isTech && s === "in_progress" && <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void doMove("waiting_customer")}>منتظر مشتری</button>}
              {isTech && ["assigned", "in_progress", "waiting_customer"].includes(s) &&
                <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void doMove("escalated")}>ارجاع به کارشناس ارشد</button>}
              {isTech && (s === "assigned" || s === "waiting_customer") &&
                <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void post(`/api/requests/${d.id}/release`, {}, () => navigate("/technician"))}>آزاد کردن (برگشت به صف)</button>}
              {(isTech ? ["assigned", "in_progress", "waiting_customer", "appointment_scheduled"] : ["new", "escalated", "assigned", "in_progress", "waiting_customer", "appointment_scheduled"]).includes(s) &&
                <button type="button" className="btn-danger-link" disabled={act.busy} onClick={async () => {
                  if (await confirm({ title: "این درخواست لغو شود؟", confirmLabel: "لغو درخواست", destructive: true })) void (isTech ? doMove("cancelled") : post(`/api/admin/requests/${d.id}/cancel`, { note }));
                }}>لغو</button>}
            </div>
          </div>
          {isTech && ["in_progress", "waiting_customer"].includes(s) && <>
            <h3 style={{ marginTop: 16 }}>نیاز به بررسی حضوری؟</h3>
            <div className="grid2">
              <label className="field"><span>نوع</span>
                <select value={appt.kind} onChange={(e) => setAppt({ ...appt, kind: e.target.value })}>
                  {Object.entries(APPOINTMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label className="field"><span>زمان پیشنهادی (با مشتری هماهنگ کن)</span>
                <input type="datetime-local" value={appt.at} onChange={(e) => setAppt({ ...appt, at: e.target.value })} /></label>
            </div>
            <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void doMove("appointment_scheduled",
              { appointmentKind: appt.kind, appointmentAt: appt.at ? new Date(appt.at).toISOString() : undefined })}>ثبت نوبت حضوری</button>
          </>}
          {!isTech && <div style={{ marginTop: 16 }}>
            {(s === "new" || s === "escalated") && <div className="row">
              <select value={techId} onChange={(e) => setTechId(e.target.value)} aria-label="انتخاب کارشناس" style={{ maxWidth: 320 }}>
                <option value="">انتخاب کارشناس…</option>
                {techs.filter((t) => s !== "escalated" || t.isSenior).map((t) =>
                  <option key={t.id} value={t.id} disabled={t.busy}>{t.name}{t.isSenior ? " (ارشد)" : ""}{t.busy ? " — مشغول" : ""}</option>)}
              </select>
              <button type="button" className="btn-primary" disabled={act.busy || !techId} onClick={() => void post(`/api/admin/requests/${d.id}/assign`, { technicianId: techId })}>سپردن</button>
            </div>}
            {["assigned", "in_progress", "waiting_customer"].includes(s) &&
              <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => void post(`/api/admin/requests/${d.id}/unassign`)}>برگرداندن به صف</button>}
          </div>}
        </Card>
      )}
      {d.closingNote && <div className="note ok">یادداشت پایان: {d.closingNote}</div>}

      <Card title="تاریخچه" icon="history">
        <ol className="timeline">{d.events.map((e) => <li key={e.id}>{faDate(e.createdAt)} · {e.byCustomer
          ? `مشتری: ${e.note ?? REQUEST_STATUS[e.toStatus]}`
          : <>{e.fromStatus ? `${REQUEST_STATUS[e.fromStatus]} ← ` : ""}{REQUEST_STATUS[e.toStatus]}{e.note && ` · ${e.note}`}</>}</li>)}</ol>
      </Card>
      {dialog}
    </main>
  );
}
