import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { api, ApiError, faDate, faDigits, latinDigits } from "../api";
import { DOCS, itemLabel, SKILLS, STATUS, TOOLS } from "../fa";
import { useApplication, type Overview } from "../useApplication";
import { ErrorNote, StatusBadge, useAction, useConfirm } from "../components/ui";
import { missingPieces, WorkAccount } from "../components/Security";
import { useSession } from "../session";
import { Markdown } from "../components/Markdown";

const MAX_BYTES = 10 * 1024 * 1024;

export function Apply() {
  const { me } = useSession();
  if (me?.role === "admin") return <main><h1>درخواست همکاری</h1><div className="note warn">با حساب کارمند نمی‌شود درخواست همکاری فرستاد.</div></main>;
  return me?.applicationStatus ? <Form /> : <Start />;
}

/** Before an application exists: the account gets what a technician needs, then the terms. The person stays a customer until approval. */
function Start() {
  const { me, refresh } = useSession();
  const [terms, setTerms] = useState(false), [privacy, setPrivacy] = useState(false);
  const act = useAction();
  const ready = missingPieces(me).length === 0;
  const start = (e: FormEvent) => { e.preventDefault(); void act.run(async () => {
    await api("/api/applications/me/start", { method: "POST", json: { acceptTerms: terms, acceptPrivacy: privacy } });
    await refresh();   // the application's status opens the form
  }); };
  return (
    <main className="form">
      <h1>درخواست همکاری</h1>
      <p className="lead">تا وقتی مدیر درخواستت را تأیید نکند، به درخواست‌های مشتری‌ها دسترسی نداری و حساب مشتری‌ات مثل قبل کار می‌کند.</p>
      <WorkAccount />
      <form className="card" onSubmit={start}>
        <label className="check"><input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} />
          <span><Link to="/policy/terms" target="_blank">شرایط همکاری کارشناس‌ها</Link> را خواندم و می‌پذیرم.</span></label>
        <label className="check"><input type="checkbox" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} />
          <span><Link to="/policy/privacy" target="_blank">اطلاعیهٔ حریم خصوصی</Link> را خواندم و می‌پذیرم.</span></label>
        <p className="muted small">این متن‌ها هنوز پیش‌نویس‌اند و ممکن است تغییر کنند؛ در آن صورت دوباره از تو تأیید گرفته می‌شود.</p>
        <ErrorNote error={act.error} />
        <button className="btn-primary" disabled={act.busy || !ready || !terms || !privacy} aria-describedby={!ready || !terms || !privacy ? "start-why" : undefined}>شروع درخواست</button>
        {(!ready || !terms || !privacy) && <p className="why" id="start-why">{ready ? "اول هر دو متن را بپذیر." : "اول بخش «حساب کاری» را کامل کن."}</p>}
      </form>
    </main>
  );
}

function Form() {
  const { me } = useSession();
  // a piece of the account that is filled in here changes what is missing
  const { data, error, reload } = useApplication(missingPieces(me).join());
  if (error) return <main><ErrorNote error={error} /></main>;
  if (!data) return <main><p className="muted">در حال بارگذاری…</p></main>;
  const old = data.status === "contact_unverified";   // from the former sign-up page: the form opens after the number and the email are confirmed
  const editing = data.status === "draft" || data.status === "info_requested";
  return (
    <main className="form">
      <div className="row">
        <h1>درخواست همکاری</h1>
        <StatusBadge domain="application" status={data.status} />
      </div>
      <StatusNotes data={data} reload={reload} />
      {(old || (editing && data.missing.some((m) => m.startsWith("account:")))) && <WorkAccount />}
      {editing && <>
        <Progress data={data} />
        <ProfileStep data={data} reload={reload} />
        <DocumentsStep data={data} reload={reload} />
        <DeclarationsStep data={data} reload={reload} />
        <SubmitStep data={data} reload={reload} />
      </>}
    </main>
  );
}

const stepDone = (d: Overview) => [!d.missing.some((m) => m.startsWith("profile")), !d.missing.some((m) => m.startsWith("doc:")),
  !d.missing.some((m) => m.startsWith("declaration:")), d.missing.length === 0];
const STEP_NAMES = ["پروفایل کاری", "مدارک", "تعهدها", "ارسال برای بررسی"];

/** DES-12: where the applicant is (first unfinished step) and what still blocks sending, at the top of the page. */
function Progress({ data }: { data: Overview }) {
  const done = stepDone(data);
  const current = done.findIndex((x) => !x) + 1 || 4;
  return (
    <section className="card progress" aria-label="پیشرفت درخواست">
      <p><strong>مرحلهٔ {faDigits(current)} از ۴</strong></p>
      <ol className="steps">{STEP_NAMES.map((n, i) => <li key={n} className={done[i] ? "done" : ""}>{done[i] ? "✓ " : ""}{n}</li>)}</ol>
      {data.missing.length > 0 && <>
        <p className="muted">برای ارسال، این موارد هنوز کامل نشده‌اند:</p>
        <ul>{data.missing.map((m) => <li key={m}>{itemLabel(m)}</li>)}</ul>
      </>}
    </section>
  );
}

/** A step card: a finished step folds to its title and opens again on click; an unfinished one is open. */
function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: ReactNode }) {
  return (
    <details className="card step" open={!done}>
      <summary><h2>{faDigits(n)}. {title}</h2>{done && <span className="badge tone-ok">تکمیل شد</span>}</summary>
      {children}
    </details>
  );
}
const Req = () => <em className="req" aria-hidden="true"> *</em>;

const canEdit = (d: Overview, item: string) => d.status === "draft" || d.requestedItems.includes(item);

function StatusNotes({ data, reload }: { data: Overview; reload: () => Promise<void> }) {
  const act = useAction();
  const { confirm, dialog } = useConfirm();
  const move = (path: string) => act.run(async () => { await api(`/api/applications/me/${path}`, { method: "POST", json: {} }); await reload(); });
  const s = data.status;
  return <>
    {s === "draft" && <p className="lead">پروفایل، مدارک و تعهدها را کامل کن و درخواستت را بفرست. تا وقتی نفرستی، هر چیزی را می‌توانی تغییر بدهی.</p>}
    {s === "info_requested" && <div className="note warn" role="status">
      <strong>مدیر اطلاعات بیشتری خواسته است:</strong> {data.requestMessage}
      <ul>{data.requestedItems.map((i) => <li key={i}>{itemLabel(i)}</li>)}</ul>
      فقط همین موارد قابل تغییرند. بعد از اصلاح، درخواست را دوباره بفرست.</div>}
    {(s === "submitted" || s === "under_review") && <div className="note ok">درخواستت در {faDate(data.submittedAt)} فرستاده شد و مدیر آن را بررسی می‌کند. نتیجه را همین‌جا می‌بینی.</div>}
    {s === "approved" && <div className="note ok">درخواستت تأیید شد. مدارکت توسط مدیر بررسی شد. <a href="/dashboard/tech">رفتن به صف درخواست‌ها</a></div>}
    {s === "rejected" && <div className="note bad">درخواستت رد شد. دلیل: {data.decisionReason}
      {data.reapplyAfter && <> · از {faDate(data.reapplyAfter)} می‌توانی دوباره درخواست بدهی.</>}</div>}
    {(s === "suspended" || s === "revoked") && <div className="note bad">{STATUS[s]}. دلیل: {data.decisionReason}<br />برای پیگیری با دفتر تماس بگیر: <span className="mono">021-88972211</span><br />پولی که تا حالا درآورده‌ای در <Link to="/dashboard/tech/wallet">کیف پول من</Link> است و می‌توانی برداشت کنی.</div>}
    {s === "withdrawn" && <div className="note warn">درخواستت را پس گرفته‌ای.</div>}
    <ErrorNote error={act.error} />
    <div className="row">
      {(s === "submitted" || s === "info_requested") && <button type="button" className="btn-ghost" disabled={act.busy}
        onClick={async () => { if (await confirm({ title: "درخواستت را پس می‌گیری؟", confirmLabel: "پس گرفتن", destructive: true })) void move("withdraw"); }}>پس گرفتن درخواست</button>}
      {(s === "rejected" || s === "withdrawn") && <button type="button" className="btn-primary" disabled={act.busy ||
        (s === "rejected" && !!data.reapplyAfter && new Date(data.reapplyAfter) > new Date())} onClick={() => void move("reapply")}>شروع دوباره</button>}
    </div>
    {dialog}
  </>;
}

function ProfileStep({ data, reload }: { data: Overview; reload: () => Promise<void> }) {
  const p = data.profile;
  const editable = canEdit(data, "profile");
  const act = useAction();
  const [saved, setSaved] = useState(false);
  const [f, setF] = useState({
    skills: p?.skills ?? [], tools: p?.tools ?? [], yearsExperience: p?.yearsExperience ?? "", onSite: p?.onSite ?? false,
    serviceArea: p?.serviceArea ?? "", workHistory: p?.workHistory ?? "", preferredHours: p?.preferredHours ?? "",
    languages: (p?.languages ?? []).join("، "), bio: p?.bio ?? "",
  });
  const toggle = (k: "skills" | "tools", v: string) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] });
  async function onSubmit(e: FormEvent) {
    e.preventDefault(); setSaved(false);
    await act.run(async () => {
      await api("/api/applications/me/profile", { method: "PUT", json: {
        ...f, yearsExperience: Number(f.yearsExperience),
        languages: f.languages.split(/[،,]/).map((x) => x.trim()).filter(Boolean),
      } });
      setSaved(true); await reload();
    });
  }
  return (
    <Step n={1} title="پروفایل کاری" done={stepDone(data)[0]}>
      <form onSubmit={onSubmit}>
        <fieldset disabled={!editable} className="bare-fieldset">
          <p className="muted small">ستاره‌دار یعنی لازم است.</p>
          <p className="field"><strong>در چه کارهایی مهارت داری؟ (حداقل یکی)</strong><Req /></p>
          <div className="chips">{Object.entries(SKILLS).map(([k, v]) =>
            <label key={k} className="chip"><input type="checkbox" checked={f.skills.includes(k)} onChange={() => toggle("skills", k)} />{v}</label>)}</div>
          <p className="field mt-14"><strong>با کدام برنامهٔ اتصال کار می‌کنی؟ (حداقل یکی)</strong><Req /></p>
          <div className="chips">{Object.entries(TOOLS).map(([k, v]) =>
            <label key={k} className="chip"><input type="checkbox" checked={f.tools.includes(k)} onChange={() => toggle("tools", k)} />{v}</label>)}</div>
          <div className="grid2 mt-14">
            <label className="field"><span>چند سال سابقهٔ کار داری؟<Req /></span>
              <input type="text" inputMode="numeric" maxLength={2} required value={faDigits(f.yearsExperience)} onChange={(e) => setF({ ...f, yearsExperience: latinDigits(e.target.value).replace(/\D/g, "") })} /></label>
            <label className="field"><span>زبان‌ها (اختیاری، با ویرگول جدا کن)</span>
              <input type="text" value={f.languages} onChange={(e) => setF({ ...f, languages: e.target.value })} /></label>
          </div>
          <label className="check"><input type="checkbox" checked={f.onSite} onChange={(e) => setF({ ...f, onSite: e.target.checked })} />
            <span>برای کار حضوری (مراجعه به محل مشتری) هم آماده‌ام. برای این کار گواهی عدم سوءپیشینه، مدرک محل سکونت و قرارداد امضاشده لازم است.</span></label>
          {f.onSite && <label className="field"><span>محدودهٔ کار حضوری (شهر و محله‌ها)<Req /></span>
            <input type="text" required value={f.serviceArea} onChange={(e) => setF({ ...f, serviceArea: e.target.value })} /></label>}
          <label className="field"><span>سابقهٔ کار (اختیاری)</span>
            <textarea value={f.workHistory} onChange={(e) => setF({ ...f, workHistory: e.target.value })} /></label>
          <label className="field"><span>ساعت‌هایی که معمولاً در دسترسی (اختیاری؛ فقط برای برنامه‌ریزی)</span>
            <input type="text" value={f.preferredHours} onChange={(e) => setF({ ...f, preferredHours: e.target.value })} /></label>
          <label className="field"><span>توضیح کوتاه دربارهٔ خودت (اختیاری؛ فقط مدیر می‌بیند)</span>
            <textarea value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} /></label>
          <ErrorNote error={act.error} />
          {saved && <div className="note ok" role="status">ذخیره شد.</div>}
          {editable && <button className="btn-primary" disabled={act.busy}>ذخیرهٔ پروفایل</button>}
        </fieldset>
      </form>
    </Step>
  );
}

function DocumentsStep({ data, reload }: { data: Overview; reload: () => Promise<void> }) {
  const act = useAction();
  const [type, setType] = useState("national_id");
  const [file, setFile] = useState<File | null>(null);
  const [localError, setLocalError] = useState("");
  const editableTypes = Object.keys(DOCS).filter((t) => canEdit(data, `doc:${t}`));
  useEffect(() => { if (editableTypes.length && !editableTypes.includes(type)) setType(editableTypes[0]); }, [editableTypes.join(), type]);

  async function onUpload(e: FormEvent) {
    e.preventDefault(); setLocalError("");
    if (!file) return;
    if (file.size > MAX_BYTES) { setLocalError("حجم فایل بیشتر از ۱۰ مگابایت است."); return; }
    if (!/\.(jpe?g|png|pdf)$/i.test(file.name)) { setLocalError("فقط فایل JPG، PNG یا PDF قابل بارگذاری است."); return; }
    const body = new FormData();
    body.append("type", type);
    body.append("file", file);
    await act.run(async () => { await api("/api/applications/me/documents", { method: "POST", body }); setFile(null); (e.target as HTMLFormElement).reset(); await reload(); });
  }
  const remove = (id: string) => act.run(async () => { await api(`/api/applications/me/documents/${id}`, { method: "DELETE" }); await reload(); });
  const have = new Set(data.documents.map((d) => d.type));

  return (
    <Step n={2} title="مدارک" done={stepDone(data)[1]}>
      <p className="muted small">عکس JPG یا PNG، هر کدام تا ۱۰ مگابایت و حداکثر ۱۰ فایل. اطلاعات جانبی عکس‌ها (مثل مکان) هنگام بارگذاری پاک می‌شود. فقط مدیر مدارکت را می‌بیند.</p>
      <ul className="steps" aria-label="مدارک لازم">
        {data.requiredDocuments.map((t) => <li key={t} className={have.has(t) ? "done" : ""}>{have.has(t) ? "✓ " : ""}{DOCS[t]}</li>)}
      </ul>
      {data.documents.length > 0 && <div className="table-wrap"><table className="cards-on-phone">
        <thead><tr><th>نوع</th><th>فایل</th><th>حجم</th><th></th></tr></thead>
        <tbody>{data.documents.map((d) => <tr key={d.id}>
          <td data-label="نوع">{DOCS[d.type]}</td><td data-label="فایل" className="mono">{d.originalName}</td><td data-label="حجم">{faDigits(Math.ceil(d.size / 1024))} KB</td>
          <td data-label="">{canEdit(data, `doc:${d.type}`) && <button type="button" className="btn-danger-link" disabled={act.busy} onClick={() => void remove(d.id)}>حذف</button>}</td>
        </tr>)}</tbody></table></div>}
      {editableTypes.length > 0 && <form onSubmit={onUpload} className="grid2 mt-12">
        <label className="field"><span>نوع مدرک</span>
          <select value={type} onChange={(e) => setType(e.target.value)}>{editableTypes.map((t) => <option key={t} value={t}>{DOCS[t]}</option>)}</select></label>
        <label className="field"><span>فایل<Req /></span>
          <input type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
        <div>
          {localError && <div className="note bad" role="alert">{localError}</div>}
          <ErrorNote error={act.error} />
          <button className="btn-primary" disabled={act.busy || !file} aria-describedby={!file ? "up-why" : undefined}>{act.busy ? "در حال بارگذاری…" : "بارگذاری"}</button>
          {!file && <p className="why" id="up-why">اول فایل را انتخاب کن.</p>}
        </div>
      </form>}
    </Step>
  );
}

function DeclarationsStep({ data, reload }: { data: Overview; reload: () => Promise<void> }) {
  const pending = data.declarations.filter((d) => !d.acceptedAt);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const act = useAction();
  useEffect(() => {
    for (const d of pending) api<{ text: string }>(`/api/policies/${d.key}`).then((p) => setTexts((t) => ({ ...t, [d.key]: p.text }))).catch(() => {});
  }, [pending.map((d) => d.key).join()]);
  async function accept() {
    await act.run(async () => {
      await api("/api/applications/me/declarations", { method: "POST", json: { keys: pending.map((d) => d.key) } });
      await reload();
    });
  }
  return (
    <Step n={3} title="تعهدها" done={stepDone(data)[2]}>
      {pending.length === 0 ? <p className="note ok">همهٔ متن‌ها را پذیرفته‌ای.</p> : <>
        {pending.map((d) => <div key={d.key}>
          <h3>{d.title}</h3>
          <div className="policy">{texts[d.key] ? <Markdown text={texts[d.key]} /> : "در حال بارگذاری…"}</div>
          <label className="check"><input type="checkbox" checked={!!checked[d.key]} onChange={(e) => setChecked({ ...checked, [d.key]: e.target.checked })} />
            <span>«{d.title}» را خواندم و رعایت می‌کنم.</span></label>
        </div>)}
        <ErrorNote error={act.error} />
        <button type="button" className="btn-primary" disabled={act.busy || pending.some((d) => !checked[d.key])}
          aria-describedby={pending.some((d) => !checked[d.key]) ? "dec-why" : undefined} onClick={() => void accept()}>ثبت پذیرش</button>
        {pending.some((d) => !checked[d.key]) && <p className="why" id="dec-why">اول همهٔ کادرها را تیک بزن.</p>}
      </>}
    </Step>
  );
}

function SubmitStep({ data, reload }: { data: Overview; reload: () => Promise<void> }) {
  const act = useAction();
  const [asked, setAsked] = useState(false), [password, setPassword] = useState("");
  const submit = () => act.run(async () => {
    try { await api("/api/applications/me/submit", { method: "POST", json: asked ? { password } : {} }); }
    catch (e) { if (e instanceof ApiError && e.code === "PASSWORD_NEEDED") { setAsked(true); return; } throw e; }   // signed in with an SMS code alone
    await reload();
  });
  return (
    <Step n={4} title="ارسال برای بررسی" done={false}>
      {data.missing.length === 0 && <p>همه چیز آماده است. بعد از ارسال، تا پایان بررسی نمی‌توانی چیزی را تغییر بدهی.</p>}
      {asked && <label className="field"><span>برای فرستادن درخواست، رمزت را بنویس.</span>
        <input type="password" dir="ltr" autoComplete="current-password" autoFocus maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} /></label>}
      <ErrorNote error={act.error} />
      <button type="button" className="btn-primary" disabled={act.busy || data.missing.length > 0 || (asked && !password)} aria-describedby={data.missing.length > 0 ? "sub-why" : undefined} onClick={() => void submit()}>
        {data.status === "info_requested" ? "ارسال دوباره" : "ارسال درخواست"}</button>
      {data.missing.length > 0 && <p className="why" id="sub-why">اول موارد ناقص بالای صفحه را کامل کن.</p>}
    </Step>
  );
}
