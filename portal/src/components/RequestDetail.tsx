import { useCallback, useEffect, useState } from "react";
import { Button, Input } from "glisse";
import { Link, useNavigate, useParams } from "react-router";
import { useSession } from "../session";
import { api, exampleDate, faDate, faDigits, jalaliDateTimeToIso } from "../api";
import { APPOINTMENT, CONTACT, EVENT_NOTES, REQUEST_STATUS, REQUEST_TOOL, REQUEST_TYPE, SAMPLE_LABEL } from "../fa";
import { Card, ErrorNote, Icon, JalaliDateTime, StatusBadge, useAction, PSelect } from "./ui";
import { StaffMoney, type StaffMoneyView } from "./StaffMoney";

interface Detail {
  id: string; code: string; type: string; status: string; category: string; os: string | null; tool: string | null; description: string;
  customerName: string | null; customerPhone: string | null; contactMethod: string | null; preferredDate: string | null; preferredSlot: string | null;
  visitChoice: string | null; address: string | null; escalationNote: string | null; appointmentKind: string | null; appointmentAt: string | null;
  appointmentNote: string | null; publicNote: string | null; closingNote: string | null; waitingSince: string | null; isSample: boolean; urgent?: boolean;
  createdAt: string; assignee: { id: string; name: string } | null;
  events: { id: string; fromStatus: string | null; toStatus: string; note: string | null; createdAt: string; byCustomer?: boolean }[];
  customerDevices?: { id: string; label: string; os: string | null; tool: string; remoteId: string | null }[];
  /** Admins only: the customer's username as typed. */
  customerUsername?: string | null;
  money?: StaffMoneyView;
}

type Panel = "resolved" | "escalated" | "cancelled" | "appointment_scheduled";
/** DES-14: each action that needs words opens its own small panel; the server needs a note for resolve, escalate and cancel. */
const PANELS: Record<Panel, { title: string; label: string; confirm: string; required: boolean; danger?: boolean }> = {
  resolved: { title: "پایان کار: یادداشت لازم است", label: "یادداشت پایان (داخلی)", confirm: "ثبت پایان کار", required: true },
  escalated: { title: "ارجاع: یادداشت لازم است", label: "چرا ارجاع می‌دهی؟ (داخلی)", confirm: "ارسال ارجاع", required: true },
  cancelled: { title: "لغو درخواست: یادداشت لازم است", label: "دلیل لغو (داخلی)", confirm: "لغو درخواست", required: true, danger: true },
  appointment_scheduled: { title: "نوبت حضوری", label: "یادداشت (اختیاری)", confirm: "ثبت نوبت حضوری", required: false },
};

/** Request detail for the assignee (role "technician") or an admin. The server checks both cases. */
export function RequestDetail({ role }: { role: "technician" | "admin" }) {
  const { id } = useParams();
  const { me } = useSession();
  const navigate = useNavigate();
  const [d, setD] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const act = useAction();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [more, setMore] = useState(false);
  const [note, setNote] = useState("");
  const [byCustomer, setByCustomer] = useState(false);
  const [publicNote, setPublicNote] = useState("");
  const [appt, setAppt] = useState({ kind: "office", date: "", time: "" });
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
    await api(`/api/requests/${d.id}/move`, { method: "POST", json: { to, note: note.trim() || undefined, publicNote, ...extra } });
    setNote(""); setPanel(null); await load();
  });
  const post = (path: string, json: unknown = {}, after?: () => void) => act.run(async () => {
    await api(path, { method: "POST", json }); setNote(""); setPanel(null); after ? after() : await load();
  });
  const openPanel = (p: Panel) => { setPanel(p); setNote(""); setByCustomer(false); setMore(false); act.setError(null); };
  const sendPanel = () => {
    if (panel === "cancelled" && !isTech) return post(`/api/admin/requests/${d.id}/cancel`, { note: note.trim(), ...(byCustomer ? { byCustomer } : {}) });
    if (panel === "appointment_scheduled") return doMove(panel, { appointmentKind: appt.kind, appointmentAt: apptIso ? new Date(apptIso).toISOString() : undefined });
    if (panel) return doMove(panel);
  };
  const apptIso = jalaliDateTimeToIso(appt.date, appt.time);
  const s = d.status;
  // An admin on a request assigned to them works it like a technician; on anyone else's they keep the admin view.
  const mineAsAdmin = role === "admin" && !!me && d.assignee?.id === me.id;
  const isTech = role === "technician" || mineAsAdmin;
  const back = role === "technician" ? "/technician" : mineAsAdmin ? "/admin/work" : "/admin/requests";

  // urgent design §9 rule 6: a cancel gives a paid urgent fee back unless the customer asked for it
  const paidUrgent = d.money?.quotes.some((q) => q.kind === "urgent_fee" && q.status === "charged" && !q.refundedAt);
  const working = !["resolved", "cancelled"].includes(s);
  return (
    <main className={working ? "has-actions" : undefined}>
      <p className="small"><Link to={back}>→ بازگشت</Link></p>
      <div className="spread">
        <h1><span className="mono">{d.code}</span> · {REQUEST_TYPE[d.type]}</h1>
        <span className="row">{d.urgent && <span className="badge warn">فوری</span>}{d.isSample && <span className="badge warn">{SAMPLE_LABEL}</span>}<StatusBadge domain="request" status={s} /></span>
      </div>
      <ErrorNote error={act.error} />
      <div className="grid2">
        <Card title="مشتری" icon="user">
          <p className="user-text">{d.customerName ? faDigits(d.customerName) : "—"}</p>
          {role === "admin" && d.customerUsername && <p className="small">نام کاربری: <span dir="ltr">{d.customerUsername}</span></p>}
          {d.customerPhone && <p><a href={`tel:${d.customerPhone}`} className="mono">{faDigits(d.customerPhone)}</a></p>}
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
          <label className="field"><span>یادداشت برای مشتری (اختیاری؛ در صفحهٔ پیگیری دیده می‌شود)</span>
            <Input size="lg" type="text" maxLength={500} value={publicNote} onValueChange={(v) => setPublicNote(v)} /></label>
          {panel && (() => {
            const P = PANELS[panel], blocked = P.required && !note.trim();
            return (
              <div className="action-panel" role="group" aria-labelledby="apT">
                <h3 id="apT">{P.title}</h3>
                {panel === "appointment_scheduled" && <div className="grid2">
                  <label className="field"><span>نوع</span>
                    <PSelect size="lg" value={appt.kind} onValueChange={(v) => setAppt({ ...appt, kind: v })}>
                      {Object.entries(APPOINTMENT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</PSelect></label>
                </div>}
                {panel === "appointment_scheduled" && <JalaliDateTime what="نوبت" required date={appt.date} time={appt.time} onChange={(v) => setAppt({ ...appt, ...v })}
                  hint={`زمان را با مشتری هماهنگ کن. تاریخ شمسی و ساعت ۲۴ ساعته، به وقت تهران؛ مثل ${exampleDate()} و ۰۹:۳۰.`} />}
                <label className="field"><span>{P.label}{P.required && <em className="req" aria-hidden="true"> *</em>}</span>
                  <textarea autoFocus required={P.required} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
                {panel === "cancelled" && !isTech && paidUrgent && <label className="check"><input type="checkbox" checked={byCustomer} onChange={(e) => setByCustomer(e.target.checked)} />
                  <span>به درخواست مشتری (هزینهٔ فوری برنمی‌گردد)</span></label>}
                <div className="row">
                  <Button variant="filled" destructive={!!P.danger} disabled={act.busy || blocked || (panel === "appointment_scheduled" && !apptIso)}
                    aria-describedby={blocked ? "apWhy" : undefined} onClick={() => void sendPanel()}>{P.confirm}</Button>
                  <Button onClick={() => setPanel(null)}>انصراف</Button>
                </div>
                {blocked && <p className="why" id="apWhy">اول یادداشت را بنویس.</p>}
              </div>
            );
          })()}
          <div className="row actions" ref={actionsRef}>
            <div className="actions-main">
              {isTech && s === "assigned" && <Button variant="filled" disabled={act.busy} onClick={() => void doMove("in_progress")}>شروع کار</Button>}
              {isTech && s === "waiting_customer" && <Button variant="filled" disabled={act.busy} onClick={() => void doMove("in_progress")}>ادامهٔ کار</Button>}
              {["in_progress", "waiting_customer", "appointment_scheduled"].includes(s) &&
                <Button variant={isTech && s === "waiting_customer" ? "glass" : "filled"} disabled={act.busy} onClick={() => openPanel("resolved")}>تمام شد</Button>}
              <Button className="more-btn" aria-expanded={more} aria-controls="actionsMore" onClick={() => setMore((o) => !o)}><Icon name="more" />بیشتر</Button>
            </div>
            <div id="actionsMore" className="actions-more" data-open={more}>
              {isTech && s === "in_progress" && <Button disabled={act.busy} onClick={() => void doMove("waiting_customer")}>منتظر مشتری</Button>}
              {isTech && ["assigned", "in_progress", "waiting_customer"].includes(s) &&
                <Button disabled={act.busy} onClick={() => openPanel("escalated")}>ارجاع به کارشناس ارشد</Button>}
              {isTech && ["in_progress", "waiting_customer"].includes(s) &&
                <Button disabled={act.busy} onClick={() => openPanel("appointment_scheduled")}>نوبت حضوری</Button>}
              {isTech && (s === "assigned" || s === "waiting_customer") &&
                <Button disabled={act.busy} onClick={() => void post(`/api/requests/${d.id}/release`, {}, () => navigate(back))}>آزاد کردن (برگشت به صف)</Button>}
              {(isTech ? ["assigned", "in_progress", "waiting_customer", "appointment_scheduled"] : ["new", "escalated", "assigned", "in_progress", "waiting_customer", "appointment_scheduled"]).includes(s) &&
                <Button destructive disabled={act.busy} onClick={() => openPanel("cancelled")}>لغو</Button>}
            </div>
          </div>
          {!isTech && <div className="mt-16">
            {(s === "new" || s === "escalated") && <div className="row">
              <PSelect size="lg" value={techId} onValueChange={(v) => setTechId(v)} aria-label="انتخاب کارشناس" className="mw-320">
                <option value="">انتخاب کارشناس…</option>
                {techs.filter((t) => s !== "escalated" || t.isSenior).map((t) =>
                  <option key={t.id} value={t.id} disabled={t.busy}>{t.name}{t.isSenior ? " (ارشد)" : ""}{t.busy ? " — مشغول" : ""}</option>)}
              </PSelect>
              <Button variant="filled" disabled={act.busy || !techId} onClick={() => void post(`/api/admin/requests/${d.id}/assign`, { technicianId: techId })}>سپردن</Button>
            </div>}
            {["assigned", "in_progress", "waiting_customer"].includes(s) &&
              <Button disabled={act.busy} onClick={() => void post(`/api/admin/requests/${d.id}/unassign`)}>برگرداندن به صف</Button>}
          </div>}
        </Card>
      )}
      {d.money && (d.money.quotes.length > 0 || d.money.freeCheck || isTech) &&
        <StaffMoney requestId={d.id} type={d.type} status={d.status} money={d.money} editable={isTech && d.assignee?.id === me?.id} reload={load} />}
      {d.closingNote && <div className="note ok">یادداشت پایان: {d.closingNote}</div>}

      <Card title="تاریخچه" icon="history">
        <ol className="timeline">{d.events.map((e) => <li key={e.id}>{faDate(e.createdAt)} · {e.byCustomer
          ? `مشتری: ${e.note ?? REQUEST_STATUS[e.toStatus]}`
          : <>{e.fromStatus ? `${REQUEST_STATUS[e.fromStatus]} ← ` : ""}{REQUEST_STATUS[e.toStatus]}{e.note && ` · ${EVENT_NOTES[e.note] ?? e.note}`}</>}</li>)}</ol>
      </Card>
    </main>
  );
}
