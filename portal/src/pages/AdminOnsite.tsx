import { useCallback, useEffect, useRef, useState } from "react";
import { api, faDate, faDigits, jalaliDateTimeToIso } from "../api";
import { SAMPLE_LABEL } from "../fa";
import { RouteMenu } from "../components/RouteMenu";
import { VisitChanges } from "../components/VisitChanges";
import { ErrorNote, JalaliDateTime, LongText, StatusBadge, useAction } from "../components/ui";
import { usePermissions } from "../session";

interface Row {
  id: string; code: string; status: string; category: string; description: string; customerName: string | null; address: string | null;
  neighbourhood?: string | null; handoverText?: string | null; handoverNote?: string | null; choiceNote?: string | null; homeOfferedAt?: string | null; appointmentKind?: string | null;
  locationLat?: number | null; locationLng?: number | null;
  preferredDate: string | null; preferredSlot: string | null; visitChoice: string | null; appointmentAt: string | null; appointmentNote: string | null;
  isSample: boolean; assignee: { id: string; name: string } | null;
}
interface Tech { id: string; name: string; isSenior: boolean; busy: boolean; scheduled: number; serviceArea: string | null }
type Panel = { id: string; kind: "assign" | "swap" | "schedule" } | null;
const UNASSIGNED = ["new", "escalated"];
const CLOSED = ["resolved", "cancelled"];

/** The city lead's in-person visits: assign, swap and schedule (design: claude/Poshtiban_PC_Growth_CityLead_Pages_Design.md). No phone is ever shown. */
export function AdminOnsite() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [techs, setTechs] = useState<Tech[]>([]);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [tech, setTech] = useState("");
  const [when, setWhen] = useState({ date: "", time: "" });
  const [note, setNote] = useState("");
  const act = useAction();
  const { can } = usePermissions();
  const assigns = can("onsite.assign"), schedules = can("onsite.schedule");
  const panelRef = useRef<HTMLDivElement>(null);
  // the form opens inline: move focus into it so keyboard and screen-reader users land on it
  useEffect(() => { if (panel) panelRef.current?.querySelector<HTMLElement>("select, input")?.focus(); }, [panel]);
  const load = useCallback(() => {
    api<Row[]>("/api/admin/onsite").then(setRows).catch(setLoadError);
    api<Tech[]>("/api/admin/onsite/technicians").then(setTechs).catch(setLoadError); // an empty picker with no reason would leave the city lead stuck
  }, []);
  useEffect(load, [load]);
  const open = (id: string, kind: NonNullable<Panel>["kind"]) => { setPanel({ id, kind }); setTech(""); setWhen({ date: "", time: "" }); setNote(""); act.setError(null); };
  const iso = jalaliDateTimeToIso(when.date, when.time);
  const submit = async () => {
    if (!panel) return;
    const body = panel.kind === "schedule" ? { at: iso ? new Date(iso).toISOString() : "", ...(note.trim() ? { note: note.trim() } : {}) } : { technicianId: tech };
    const ok = await act.run(() => api(`/api/admin/onsite/${panel.id}/${panel.kind}`, { method: "POST", json: body }));
    if (ok !== undefined) { setPanel(null); load(); }
  };
  const unassign = async (id: string) => { if (await act.run(() => api(`/api/admin/onsite/${id}/unassign`, { method: "POST", json: {} })) !== undefined) load(); };

  const item = (r: Row) => {
    const closed = CLOSED.includes(r.status);
    return <li key={r.id} className="card onsite-row">
      <p><span className="mono" id={`oc-${r.id}`}>{r.code}</span> <StatusBadge domain="request" status={r.status} />{r.isSample && <span className="badge"> {SAMPLE_LABEL}</span>}</p>
      <p><strong>{r.category}</strong></p>
      <LongText text={r.description} limit={200} />
      {r.handoverText && <div className="note small"><p className="user-text">توضیح برای مشتری: {r.handoverText}</p>{r.handoverNote && <p className="user-text">نکته برای کارشناس حضوری: {r.handoverNote}</p>}</div>}
      {r.choiceNote && <p className="small user-text">توضیح مشتری: {r.choiceNote}</p>}
      <p className="muted small">
        <span className="user-text">{r.customerName ? faDigits(r.customerName) : "—"}</span> · {r.visitChoice === "visit" ? <span className="user-text">{[r.neighbourhood, r.address ?? "—"].filter(Boolean).join("، ")}</span> : <span className="badge">مراجعه به دفتر</span>}
        {r.preferredDate && <> · زمان دلخواه: <span className="user-text">{faDigits(r.preferredDate)}</span> {r.preferredSlot ?? ""}</>}
      </p>
      {r.locationLat != null && r.locationLng != null && <RouteMenu lat={r.locationLat} lng={r.locationLng} />}
      <p>وقت ویزیت: {r.appointmentAt ? faDate(r.appointmentAt) : "هنوز تعیین نشده"}{r.appointmentNote && <> · <span className="user-text">{faDigits(r.appointmentNote)}</span></>} · کارشناس: {r.assignee?.name ?? "—"}</p>
      {!closed && (assigns || schedules) && <div className="row-actions">
        {assigns && !r.assignee && <button type="button" className="btn-ghost" aria-describedby={`oc-${r.id}`} onClick={() => open(r.id, "assign")}>سپردن به کارشناس</button>}
        {schedules && r.assignee && <button type="button" className="btn-ghost" aria-describedby={`oc-${r.id}`} onClick={() => open(r.id, "schedule")}>{r.appointmentAt ? "تغییر وقت" : "تعیین وقت"}</button>}
        {assigns && r.assignee && r.appointmentAt && r.status === "appointment_scheduled" && <button type="button" className="btn-ghost" aria-describedby={`oc-${r.id}`} onClick={() => open(r.id, "swap")}>تعویض کارشناس</button>}
        {assigns && r.assignee && !(r.appointmentAt && r.status === "appointment_scheduled") && <button type="button" className="btn-ghost" aria-describedby={`oc-${r.id}`} onClick={() => void unassign(r.id)}>برداشتن کارشناس</button>}
      </div>}
      {!closed && schedules && <VisitChanges base="/api/admin/onsite" reload={load} v={{ id: r.id, code: r.code, home: (r.appointmentKind ?? (r.visitChoice === "visit" ? "onsite" : "office")) === "onsite", assigned: !!r.assignee, hasTime: false,
        address: r.address, neighbourhood: r.neighbourhood, homeOfferedAt: r.homeOfferedAt }} />}
      {panel?.id === r.id && <div className="onsite-panel" ref={panelRef}>
        {panel.kind === "schedule"
          ? <><JalaliDateTime what="ویزیت" required date={when.date} time={when.time} onChange={setWhen} />
              <label className="field"><span>یادداشت</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></label></>
          : <label className="field"><span>کارشناس</span>
              <select value={tech} onChange={(e) => setTech(e.target.value)}>
                <option value="">انتخاب کن</option>
                {techs.filter((t) => t.id !== r.assignee?.id).map((t) => <option key={t.id} value={t.id}>{faDigits(t.name)}{t.serviceArea ? ` · ${t.serviceArea}` : ""}{t.busy ? " · مشغول" : ""}{t.scheduled ? ` · ${faDigits(t.scheduled)} ویزیت` : ""}</option>)}
              </select></label>}
        <ErrorNote error={act.error} />
        <button type="button" className="btn-primary" disabled={act.busy || (panel.kind === "schedule" ? !iso : !tech)} onClick={() => void submit()}>ثبت</button>
        <button type="button" className="btn-ghost" onClick={() => setPanel(null)}>انصراف</button>
      </div>}
    </li>;
  };

  const list = rows ?? [];
  const waiting = list.filter((r) => UNASSIGNED.includes(r.status));
  const planned = list.filter((r) => !UNASSIGNED.includes(r.status) && !CLOSED.includes(r.status));
  const done = list.filter((r) => CLOSED.includes(r.status));
  return (
    <main className="wide">
      <h1>ویزیت‌های حضوری</h1>
      <ErrorNote error={loadError} />
      {panel === null && <ErrorNote error={act.error} />}
      {rows === null ? !loadError && <p className="muted">در حال بارگذاری…</p> : <>
      <section><h2>بدون کارشناس</h2>{waiting.length ? <ul className="plain">{waiting.map(item)}</ul> : <p className="muted">همهٔ درخواست‌های حضوری کارشناس دارند.</p>}</section>
      <section><h2>برنامهٔ ویزیت‌ها</h2>{planned.length ? <ul className="plain">{planned.map(item)}</ul> : <p className="muted">ویزیتی در برنامه نیست.</p>}</section>
      {done.length > 0 && <details><summary>انجام‌شده در ۷ روز اخیر</summary><ul className="plain">{done.map(item)}</ul></details>}
      </>}
    </main>
  );
}
