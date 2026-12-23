import { useCallback, useEffect, useState } from "react";
import { api, faDay, faDigits, faTime, isoToJalali, jalaliDateTimeToIso, tehranIso } from "../api";
import { ErrorNote, JalaliDateTime, StatusBadge, useAction, useConfirm } from "../components/ui";

interface Row {
  id: string; code: string; status: string; category: string; customerName: string | null; hasPhone: boolean; assignee: { id: string; name: string } | null; appointmentAt: string | null;
  preferredDay: string | null; preferredDate: string | null; preferredSlot: string | null; lostDay: string | null; lostSmsFailed: boolean; byCustomer: boolean;
}
type Lists = Record<"closed" | "waiting" | "home", Row[]>;
const when = (iso: string) => `${faDay(tehranIso(Date.parse(iso)))}، ساعت ${faTime(iso)}`;

/** Customer service: people booked at a time the office is closed, and people whose day isn't confirmed yet (claude/Poshtiban_PC_Reservations_Design.md). */
export function AdminReservations() {
  const [lists, setLists] = useState<Lists | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [phones, setPhones] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState<{ id: string; date: string; time: string } | null>(null);
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const load = useCallback(() => api<Lists>("/api/admin/reservations").then((l) => { setLists(l); setLoadError(null); }).catch(setLoadError), []);
  useEffect(() => { void load(); }, [load]);
  const post = (path: string, json: object = {}) => act.run(async () => {
    try { await api(path, { method: "POST", json }); setEdit(null); }
    finally { await load(); } // also after a refusal: somebody else may have dealt with it
  });
  const showPhone = (id: string) => act.run(async () => {
    const r = await api<{ customerPhone: string }>(`/api/requests/${id}/phone`, { method: "POST", json: {} });
    setPhones((p) => ({ ...p, [id]: r.customerPhone }));
  });
  const noAnswer = async (r: Row) => { if (await confirm({ title: "وقت این مشتری لغو شود؟", confirmLabel: "لغو وقت و فرستادن پیامک", destructive: true,
    message: "پیامک می‌گیرد که نوبتش لغو شده و می‌تواند با دفتر تماس بگیرد یا در سایت روز دیگری انتخاب کند. خود درخواست باز می‌ماند." })) void post(`/api/admin/reservations/${r.id}/no-answer`); };
  const iso = edit && jalaliDateTimeToIso(edit.date, edit.time);

  const item = (r: Row, kind: keyof Lists) => <li key={r.id} className="card onsite-row">
    <p><span className="mono" id={`rv-${r.id}`}>{r.code}</span> <StatusBadge domain="request" status={r.status} label={r.status === "appointment_scheduled" && !r.appointmentAt ? "بدون وقت" : undefined} />{r.lostSmsFailed && <> <span className="badge warn">پیامک نرفت؛ تماس بگیر</span></>}</p>
    <p><strong className="user-text">{r.customerName ? faDigits(r.customerName) : "—"}</strong> · {r.category}</p>
    {r.appointmentAt && <p>وقت: {when(r.appointmentAt)}</p>}
    {r.lostDay && <p>وقتش در {faDay(r.lostDay)} به‌خاطر تعطیلی لغو شد.</p>}
    {!r.appointmentAt && r.preferredDate && !r.lostDay && <p>{r.byCustomer ? "روز تازه‌ای که مشتری انتخاب کرده" : "روز پیشنهادی"}: <span className="user-text">{faDigits(r.preferredDate)}</span>{r.preferredSlot && ` · ${r.preferredSlot}`}</p>}
    <p className="muted small">کارشناس: {r.assignee?.name ?? "—"}</p>
    {kind !== "home" && <>
      {phones[r.id] && <p>شماره: <a href={`tel:${phones[r.id]}`} dir="ltr" className="mono">{faDigits(phones[r.id])}</a></p>}
      {!r.assignee && <p className="why">برای تعیین وقت، اول باید کارشناس داشته باشد؛ از مدیر دفتر شهر بخواه.</p>}
      <div className="row-actions">
        {r.hasPhone && !phones[r.id] && <button type="button" className="btn-ghost" disabled={act.busy} aria-describedby={`rv-${r.id}`} onClick={() => void showPhone(r.id)}>نمایش شماره</button>}
        {r.assignee && <button type="button" className="btn-ghost" aria-describedby={`rv-${r.id}`}
          onClick={() => { act.setError(null); setEdit({ id: r.id, date: r.preferredDay && !r.appointmentAt ? faDigits(isoToJalali(r.preferredDay)) : "", time: "" }); }}>{r.appointmentAt ? "وقت تازه" : "تعیین وقت"}</button>}
        {kind === "closed" && <button type="button" className="btn-danger-link" disabled={act.busy} aria-describedby={`rv-${r.id}`} onClick={() => void noAnswer(r)}>جواب نداد</button>}
      </div>
      {edit?.id === r.id && <div className="onsite-panel">
        <JalaliDateTime what="نوبت" required date={edit.date} time={edit.time} onChange={(v) => setEdit({ id: r.id, ...v })} />
        <div className="row-actions">
          <button type="button" className="btn-primary" disabled={act.busy || !iso} onClick={() => void post(`/api/admin/reservations/${r.id}/time`, { at: new Date(iso!).toISOString() })}>ثبت وقت</button>
          <button type="button" className="btn-ghost" onClick={() => setEdit(null)}>انصراف</button>
        </div>
      </div>}
    </>}
  </li>;
  const section = (kind: keyof Lists, title: string, lead: string, empty: string) => <section>
    <h2>{title}</h2><p className="muted small">{lead}</p>
    {lists![kind].length ? <ul className="plain">{lists![kind].map((r) => item(r, kind))}</ul> : <p className="muted">{empty}</p>}
  </section>;
  return <main className="wide">
    <h1>نوبت‌ها</h1>
    <ErrorNote error={loadError ?? act.error} />
    {!lists ? !loadError && <p className="muted">در حال بارگذاری…</p> : <>
      {section("closed", "نوبت‌های زمان تعطیلی", "دفتر در این زمان بسته است. زنگ بزن و وقت تازه بگذار؛ اگر جواب نداد، پیامک می‌گیرد. اگر کسی کاری نکند، ساعت ۱۶ روز قبل خودکار پیامک می‌رود.", "هیچ نوبتی در روز تعطیل نیست.")}
      {section("waiting", "منتظر تعیین وقت", "روزی که انتخاب کرده‌اند نزدیک یا تعطیل است، یا وقتشان لغو شده. هنوز وقت قطعی ندارند.", "کسی منتظر وقت نیست.")}
      {lists.home.length > 0 && section("home", "ویزیت در محل مشتری، در زمان تعطیلی", "فقط برای اطلاع: بسته بودن دفتر این‌ها را لغو نمی‌کند.", "")}
    </>}
    {dialog}
  </main>;
}
