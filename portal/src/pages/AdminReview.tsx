import { DeskNumber, RecoverCode } from "../components/RecoverCode";
import { EnterAccount } from "../components/Inside";
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { usePermissions } from "../session";
import { api, faDate, faDigits, jalaliDateTimeToIso } from "../api";
import { DOCS, itemLabel, SKILLS, STATUS, TOOLS } from "../fa";
import { Card, ErrorNote, JalaliDateTime, StatusBadge, useAction, useConfirm } from "../components/ui";

interface Detail {
  application: { id: string; userId: string; status: string; submittedAt: string | null; decidedAt: string | null; decisionReason: string | null;
    requestedItems: string[]; requestMessage: string | null; interviewAt: string | null; interviewOutcome: string | null; interviewNotes: string | null;
    notes: { id: string; body: string; createdAt: string }[] };
  user: { id: string; name: string; email: string; emailVerified: boolean; phoneNumber: string | null; phoneNumberVerified: boolean; isSenior: boolean; banned?: boolean | null };
  profile: { skills: string[]; tools: string[]; yearsExperience: number | null; workHistory: string | null; onSite: boolean; serviceArea: string | null;
    preferredHours: string | null; languages: string[]; bio: string | null } | null;
  documents: { id: string; type: string; originalName: string; mimeType: string; size: number; createdAt: string; deletedAt: string | null }[];
  declarations: { key: string; version: string; acceptedAt: string }[];
  missing: string[]; requestableItems: string[];
}

const POLICY_TITLE: Record<string, string> = { terms: "شرایط همکاری", privacy: "حریم خصوصی", code_of_conduct: "اصول رفتار حرفه‌ای" };
const OUTCOME: Record<string, string> = { passed: "قبول", failed: "رد", not_held: "انجام نشده" };

export function AdminReview() {
  const { id } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const { can } = usePermissions();
  const decides = can("applications.decide");
  const load = useCallback(() => api<Detail>(`/api/admin/applications/${id}`).then(setD).catch(setLoadError), [id]);
  useEffect(() => { void load(); }, [load]);
  const [reason, setReason] = useState("");
  const [items, setItems] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [interview, setInterview] = useState({ date: "", time: "", outcome: "", notes: "" });
  const [note, setNote] = useState("");

  if (loadError) return <main><ErrorNote error={loadError} /></main>;
  if (!d) return <main><p className="muted">در حال بارگذاری…</p></main>;
  const a = d.application;
  const heldIso = jalaliDateTimeToIso(interview.date, interview.time);
  const post = (path: string, json: unknown = {}) => act.run(async () => {
    await api(`/api/admin/applications/${a.id}/${path}`, { method: "POST", json }); setReason(""); await load();
  });

  return (
    <main>
      <p className="small"><Link to="/dashboard/office/applications">→ بازگشت به فهرست</Link></p>
      <div className="spread"><h1 className="user-text">{d.user.name}</h1><div className="row">{!d.user.banned && <EnterAccount id={a.userId} name={d.user.name} />}<StatusBadge domain="application" status={a.status} /></div></div>
      <p className="muted small">این بررسی فقط سازگاری مدارک با پروفایل را نشان می‌دهد و استعلام رسمی هویت نیست.</p>
      <ErrorNote error={act.error} />

      <div className="grid2">
        <Card title="تماس" icon="user">
          <p className="mono">{d.user.email} {d.user.emailVerified ? "✓" : "✗"}</p>
          <p className="mono">{d.user.phoneNumber ? faDigits(d.user.phoneNumber) : "—"} {d.user.phoneNumberVerified ? "✓" : "✗"}</p>
          <p className="muted small">ارسال: {faDate(a.submittedAt)}</p>
        </Card>
        <Card title="پروفایل" icon="wrench">
          {d.profile ? <>
            <p>مهارت‌ها: {d.profile.skills.map((s) => SKILLS[s]).join("، ") || "—"}</p>
            <p>ابزارها: {d.profile.tools.map((t) => TOOLS[t]).join("، ") || "—"}</p>
            <p>سابقه: {d.profile.yearsExperience != null ? `${faDigits(d.profile.yearsExperience)} سال` : "—"}</p>
            <p>کار حضوری: {d.profile.onSite ? `بله — ${d.profile.serviceArea ?? ""}` : "خیر"}</p>
            {d.profile.workHistory && <p className="small user-text">سابقهٔ کار: {d.profile.workHistory}</p>}
            {d.profile.preferredHours && <p className="small user-text">ساعت‌ها: {d.profile.preferredHours}</p>}
            {d.profile.bio && <p className="small user-text">توضیح: {d.profile.bio}</p>}
          </> : <p className="muted">هنوز پر نشده.</p>}
        </Card>
      </div>

      {can("documents.view") && <Card title="مدارک" icon="list">
        {d.missing.length > 0 && <div className="note warn">کامل نیست: {d.missing.map(itemLabel).join("، ")}</div>}
        <div className="table-wrap"><table className="cards-on-phone">
          <thead><tr><th>نوع</th><th>فایل</th><th>حجم</th><th>زمان</th><th></th></tr></thead>
          <tbody>{d.documents.map((doc) => <tr key={doc.id}>
            <td data-label="نوع">{DOCS[doc.type]}</td><td data-label="فایل" className="mono">{doc.originalName}</td><td data-label="حجم">{faDigits(Math.ceil(doc.size / 1024))} KB</td><td data-label="زمان">{faDate(doc.createdAt)}</td>
            <td data-label="">{doc.deletedAt ? <span className="muted small">پاک شده</span> :
              <a href={`/api/admin/documents/${doc.id}`} target="_blank" rel="noreferrer">مشاهده</a>}</td>
          </tr>)}</tbody>
        </table></div>
        <p className="muted small">هر بار مشاهدهٔ مدرک در گزارش فعالیت ثبت می‌شود.</p>
      </Card>}

      <Card title="مصاحبه" icon="calendar">
        {a.interviewOutcome && <p>نتیجهٔ ثبت‌شده: {OUTCOME[a.interviewOutcome]} {a.interviewAt && `· ${faDate(a.interviewAt)}`} {a.interviewNotes && `· ${a.interviewNotes}`}</p>}
        {!decides ? !a.interviewOutcome && <p className="muted">هنوز ثبت نشده.</p> : <>
        <div className="grid2">
          <label className="field"><span>نتیجه</span>
            <select value={interview.outcome} onChange={(e) => setInterview({ ...interview, outcome: e.target.value })}>
              <option value="">انتخاب کن</option>
              {Object.entries(OUTCOME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        </div>
        <JalaliDateTime what="مصاحبه" date={interview.date} time={interview.time} onChange={(v) => setInterview({ ...interview, ...v })} />
        <label className="field"><span>یادداشت مصاحبه</span>
          <textarea value={interview.notes} onChange={(e) => setInterview({ ...interview, notes: e.target.value })} /></label>
        <button type="button" className="btn-ghost" disabled={act.busy || !interview.outcome || (!!(interview.date.trim() || interview.time.trim()) && !heldIso)} onClick={() => act.run(async () => {
          await api(`/api/admin/applications/${a.id}/interview`, { method: "PUT", json: {
            outcome: interview.outcome, notes: interview.notes, heldAt: heldIso ? new Date(heldIso).toISOString() : null } });
          await load();
        })}>ثبت مصاحبه</button>
        </>}
      </Card>

      {(decides || !!a.decisionReason || (a.status === "approved" && can("technicians.senior_set"))) && <Card title="تصمیم" icon="shield">
        {a.decisionReason && <p className="muted small">آخرین دلیل ثبت‌شده: {a.decisionReason}</p>}
        {decides && a.status === "submitted" && <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void post("open")}>شروع بررسی</button>}
        {decides && a.status === "under_review" && <>
          <div className="decision">
            <h3>تأیید</h3>
            <p className="muted small">کارشناس می‌تواند درخواست مشتری بگیرد.</p>
            <button type="button" className="btn-primary" disabled={act.busy} onClick={async () => { if (await confirm({ title: "این کارشناس تأیید شود؟", confirmLabel: "تأیید" })) void post("approve"); }}>تأیید</button>
          </div>
          <div className="decision">
            <h3>درخواست اطلاعات بیشتر</h3>
            <div className="chips">{d.requestableItems.map((i) => <label key={i} className="chip">
              <input type="checkbox" checked={items.includes(i)} onChange={() => setItems(items.includes(i) ? items.filter((x) => x !== i) : [...items, i])} />{itemLabel(i)}</label>)}</div>
            <label className="field mt-10"><span>پیام برای کارشناس</span>
              <textarea value={message} onChange={(e) => setMessage(e.target.value)} /></label>
            <button type="button" className="btn-ghost" disabled={act.busy || items.length === 0} onClick={async () => {
              if (await confirm({ title: "درخواست اطلاعات بیشتر فرستاده شود؟", message: "کارشناس باید مدارک را کامل کند و دوباره بفرستد.", confirmLabel: "فرستادن" })) void post("request-info", { items, message });
            }}>فرستادن درخواست</button>
          </div>
          <div className="decision">
            <h3>رد درخواست</h3>
            <label className="field"><span>دلیل رد (به کارشناس نشان داده می‌شود)</span>
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            <button type="button" className="btn-danger-link" disabled={act.busy || reason.trim().length < 3}
              onClick={async () => { if (await confirm({ title: "این درخواست رد شود؟", message: "دلیل رد برای کارشناس نمایش داده می‌شود.", confirmLabel: "رد درخواست", destructive: true })) void post("reject", { reason: reason.trim() }); }}>رد</button>
          </div>
        </>}
        {decides && ["approved", "suspended"].includes(a.status) && <>
          <label className="field mt-16"><span>دلیل (برای رد، تعلیق یا لغو لازم است؛ به کارشناس نشان داده می‌شود)</span>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="row">
            {a.status === "approved" && <button type="button" className="btn-danger-link" disabled={act.busy} onClick={() => void post("suspend", { reason })}>تعلیق</button>}
            {a.status === "suspended" && <button type="button" className="btn-primary" disabled={act.busy} onClick={() => void post("reinstate")}>بازگرداندن</button>}
            {["approved", "suspended"].includes(a.status) && <button type="button" className="btn-danger-link" disabled={act.busy}
              onClick={async () => { if (await confirm({ title: "همکاری برای همیشه لغو شود؟", confirmLabel: "لغو همکاری", destructive: true })) void post("revoke", { reason }); }}>لغو همکاری</button>}
          </div>
        </>}
        {a.status === "approved" && can("technicians.senior_set") && <div className="row mt-16">
          <span>سطح: {d.user.isSenior ? "کارشناس ارشد" : "کارشناس"}</span>
          <button type="button" className="btn-ghost" disabled={act.busy} onClick={() => act.run(async () => {
            await api(`/api/admin/technicians/${a.userId}/senior`, { method: "POST", json: { isSenior: !d.user.isSenior } }); await load();
          })}>{d.user.isSenior ? "برداشتن سطح ارشد" : "ارشد کردن"}</button>
        </div>}
      </Card>}

      {can("accounts.recover") && ["approved", "suspended", "revoked"].includes(a.status) && <><RecoverCode people={[{ id: a.userId, name: d.user.name }]} /><DeskNumber people={[{ id: a.userId, name: d.user.name }]} onDone={() => void load()} /></>}

      <Card title="یادداشت‌های داخلی" icon="inbox">
        <p className="muted small">فقط مدیرها می‌بینند.</p>
        <ul>{a.notes.map((n) => <li key={n.id} className="user-text">{n.body} <span className="muted small">· {faDate(n.createdAt)}</span></li>)}</ul>
        {decides && <><label className="field"><span className="sr-only">یادداشت جدید</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="یادداشت جدید…" /></label>
        <button type="button" className="btn-ghost" disabled={act.busy || !note.trim()} onClick={() => act.run(async () => {
          await api(`/api/admin/applications/${a.id}/notes`, { method: "POST", json: { body: note } }); setNote(""); await load();
        })}>افزودن یادداشت</button></>}
      </Card>

      <Card title="پذیرش متن‌ها" icon="history">
        <ul className="small">{d.declarations.map((x, i) => <li key={i}>{POLICY_TITLE[x.key] ?? x.key} · <span className="mono">{x.version}</span> · {faDate(x.acceptedAt)}</li>)}</ul>
      </Card>
    {dialog}
    </main>
  );
}
