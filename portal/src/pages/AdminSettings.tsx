import { useCallback, useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { api, ApiError, faDate, faDigits } from "../api";
import { ErrorNote, useAction } from "../components/ui";
import { num } from "./AdminServices";

type Value = number | boolean | string[];
interface Line { value: Value; normal: Value; min?: number; max?: number; by: string | null; at: string | null }
/** `when`: from when a change counts, as the server uses it. `agreed`: what it does to money somebody already counts on. `texts`: where the value is also written by hand. */
interface About { name: string; what: string; unit?: string; when: string; agreed?: string; texts?: string }

const DECIDE = "از همین حالا، برای هر تأیید بعدی؛ موردهایی که الان منتظر تأییدند هم با مقدار تازه سنجیده می‌شوند.";
const PAY_WHEN = "برای هر کاری که از این به بعد پولش قطعی شود. پولی که در کیف پول کارشناس نشسته عوض نمی‌شود.";
const PAY_AGREED = "کارهایی که قیمتشان پذیرفته شده یا تمام شده‌اند ولی هنوز قطعی نشده‌اند هم با مقدار تازه حساب می‌شوند؛ یعنی سهم کارشناس از کاری که الان در دست دارد عوض می‌شود.";
const PAY_CODES = "کدهای هدیه‌ای که الان کار می‌کنند با درصد خودشان می‌مانند؛ بعد از بالا بردن سهم، صفحهٔ «کدها» را هم ببین.";
const NIGHT = "اگر ساعت شروع و پایان یکی باشد، هیچ ساعتی شب حساب نمی‌شود.";
const SMS_DONE = "پیامک «کار تمام شد» می‌گوید ۴۸ ساعت؛ متن آن در پنل پیامک جداست.";

/** Drafts until the owner approves them. Every key the server lists must be here (settings.test.tsx compares). */
export const GROUPS: [name: string, keys: Record<string, About>][] = [
  ["سقف تأیید", {
    "limits.refund_credits": { name: "سقف برگشت اعتبار", unit: "اعتبار", what: "جمع برگشت‌های یک مشتری در ۳۰ روز. بالاتر از آن را فقط مدیر کل تأیید می‌کند. پذیرش اعتراض به کاری که مستقیم به کارشناس پرداخت شده هم همین سقف را دارد.", when: DECIDE },
    "limits.goodwill_credits": { name: "سقف اعتبار هدیه", unit: "اعتبار", what: "جمع اعتبارهای «هدیه / جبران» یک مشتری در ۳۰ روز. بالاتر از آن را فقط مدیر کل تأیید می‌کند.", when: DECIDE },
    "limits.cashout_toman": { name: "سقف برداشت مشتری", unit: "تومان", what: "برداشت بزرگ‌تر از این را فقط مدیر کل تأیید می‌کند.", when: DECIDE },
    "limits.payout_toman": { name: "سقف برداشت کارشناس", unit: "تومان", what: "برداشت بزرگ‌تر از این را فقط مدیر کل تأیید می‌کند.", when: DECIDE },
  }],
  ["کارها", {
    "jobs.free_check_minutes": { name: "بررسی رایگان", unit: "دقیقه", what: "زمانی که کارشناس برای بررسی رایگان یک درخواست ریموت دارد.", when: "از همین حالا؛ زمان بررسی‌هایی که الان در جریان‌اند هم عوض می‌شود.", texts: "در بخش قیمت‌های سایت (فارسی و انگلیسی) و در شرایط استفادهٔ مشتری هم نوشته شده." },
    "jobs.confirm_hours": { name: "تأیید خودکار کار", unit: "ساعت", what: "اگر مشتری بعد از خبر پایان کار تا این زمان جوابی ندهد، کار خودکار تأیید و پولش قطعی می‌شود.", when: "از همین حالا، برای هر کار تمام‌شده‌ای که هنوز تأیید نشده.", agreed: "مشتری‌هایی که خبر پایان کار را گرفته‌اند هم زمانشان عوض می‌شود. با کم کردن، کارهایی که از زمان تازه گذشته‌اند حداکثر تا یک ساعت دیگر تأیید می‌شوند.", texts: SMS_DONE },
    "jobs.dispute_hours": { name: "مهلت اعتراض", unit: "ساعت", what: "زمانی که مشتری بعد از خبر پایان کار برای اعتراض دارد. درآمد کارشناس هم تا پایان همین مهلت قابل برداشت نیست.", when: "برای مشتری از همین حالا، برای کارهای تمام‌شده هم. برای کارشناس، از درآمدهایی که از این به بعد قطعی شوند.", agreed: "با کم کردن، مهلت مشتری‌هایی که کارشان تازه تمام شده هم کوتاه می‌شود. با زیاد کردن، کارهای قدیمی که مستقیم به کارشناس پرداخت شده‌اند دوباره برای اعتراض باز می‌شوند، اگر هنوز در مهلت تازه باشند. برای کارهایی که با اعتبار پرداخت و قطعی شده‌اند، مهلت اعتراض و زمان آزاد شدن درآمد کارشناس عقب نمی‌رود.", texts: SMS_DONE },
    "jobs.visit_fee_credits": { name: "هزینهٔ آمدن کارشناس", unit: "اعتبار", what: "برای هر ویزیت در خانه یا محل کار مشتری نگه داشته می‌شود. صفر یعنی رایگان.", when: "برای ویزیت‌هایی که از این به بعد ثبت شوند. هزینه‌ای که نگه داشته یا گرفته شده عوض نمی‌شود." },
    "jobs.welcome_off_percent": { name: "تخفیف اولین درخواست", unit: "٪", what: "تخفیف هر خدمت در اولین درخواست مشتری. صفر یعنی بدون تخفیف.", when: "برای هر قیمتی که از این به بعد پذیرفته شود. قیمت‌های پذیرفته‌شده عوض نمی‌شوند.", agreed: "قیمت‌هایی که فرستاده شده‌اند و مشتری هنوز جواب نداده هم با تخفیف تازه حساب می‌شوند؛ مشتری پیش از قبول، جمع تازه را می‌بیند. خدمتی هم که مشتری با جمع قبلی قبول کرده ولی کارشناس هنوز برنداشته، شاید دوباره منتظر جواب او بماند.", texts: "در بخش قیمت‌های سایت (فارسی و انگلیسی) «۵۰٪ تخفیف» نوشته شده." },
    "jobs.welcome_max_credits": { name: "سقف تخفیف اولین درخواست", unit: "اعتبار", what: "بیشترین تخفیفی که اولین درخواست روی هم می‌گیرد. صفر یعنی بدون تخفیف.", when: "برای هر قیمتی که از این به بعد پذیرفته شود. قیمت‌های پذیرفته‌شده عوض نمی‌شوند.", agreed: "قیمت‌هایی که فرستاده شده‌اند و مشتری هنوز جواب نداده هم با سقف تازه حساب می‌شوند؛ مشتری پیش از قبول، جمع تازه را می‌بیند. خدمتی هم که مشتری با جمع قبلی قبول کرده ولی کارشناس هنوز برنداشته، شاید دوباره منتظر جواب او بماند." },
    "jobs.company_share_percent": { name: "سهم شرکت از پرداخت مستقیم", unit: "٪", what: "وقتی مشتری کار حضوری را مستقیم به کارشناس پرداخت می‌کند، این درصد از کیف پول کارشناس کم می‌شود.", when: "برای هر کاری که از این به بعد تمام شود. سهمی که کم شده عوض نمی‌شود.", agreed: "کارهایی که قیمتشان پذیرفته شده ولی هنوز تمام نشده‌اند هم با درصد تازه حساب می‌شوند." },
  }],
  ["دستمزد کارشناس‌ها", {
    "pay.share_percent": { name: "سهم کارشناس", unit: "٪", what: "سهم کارشناس از هر کاری که با اعتبار پرداخت می‌شود، هزینهٔ آمدن و هزینهٔ فوری. با دو پاداش زیر روی هم بیشتر از ۱۰۰٪ نمی‌شود.", when: PAY_WHEN, agreed: `${PAY_AGREED} ${PAY_CODES}` },
    "pay.senior_bonus_percent": { name: "پاداش کارشناس ارشد", unit: "٪", what: "به سهم کارشناس ارشد اضافه می‌شود.", when: PAY_WHEN, agreed: `${PAY_AGREED} ${PAY_CODES}` },
    "pay.night_bonus_percent": { name: "پاداش شب", unit: "٪", what: "به سهم کارهایی که شب تمام می‌شوند اضافه می‌شود.", when: PAY_WHEN, agreed: `${PAY_AGREED} ${PAY_CODES}` },
    "pay.night_from_hour": { name: "شروع شب", unit: "clock", what: `از این ساعت به وقت تهران، پاداش شب حساب می‌شود. ${NIGHT}`, when: PAY_WHEN, agreed: PAY_AGREED },
    "pay.night_to_hour": { name: "پایان شب", unit: "clock", what: `تا این ساعت به وقت تهران، پاداش شب حساب می‌شود. ${NIGHT}`, when: PAY_WHEN, agreed: PAY_AGREED },
    "pay.min_withdrawal_toman": { name: "کمترین برداشت", unit: "تومان", what: "کارشناس کمتر از این نمی‌تواند برداشت کند. کسی که همکاری‌اش تمام شده می‌تواند همهٔ باقی‌مانده را بردارد.", when: "برای درخواست‌های برداشت بعدی. برداشتی که ثبت شده عوض نمی‌شود." },
    "pay.debt_limit_toman": { name: "سقف بدهی", unit: "تومان", what: "کارشناسی که بیشتر از این بدهکار باشد درخواست تازه نمی‌گیرد.", when: "از همین حالا؛ کارشناسی که الان بیشتر از مقدار تازه بدهکار است تا تسویه درخواست تازه نمی‌گیرد. کاری که در دست دارد می‌ماند." },
    "pay.sheba_wait_days": { name: "صبر بعد از تغییر شبا", unit: "روز", what: "بعد از ثبت یا تغییر شماره شبا، کارشناس این مدت نمی‌تواند برداشت کند.", when: "برای درخواست‌های برداشت بعدی، حتی اگر شبا قبلاً عوض شده باشد. برداشتی که ثبت شده عوض نمی‌شود." },
  }],
  ["فوری و طرح‌ها", {
    "urgent.fee_credits": { name: "هزینهٔ درخواست فوری", unit: "اعتبار", what: "صفر یعنی گزینهٔ فوری برای همه خاموش است، برای مشترک‌ها هم.", when: "برای درخواست‌های فوری بعدی. هزینه‌ای که نگه داشته یا گرفته شده عوض نمی‌شود.",
      agreed: "اگر کارشناس درخواست فوری را پیش از شروع پس بدهد یا به کارشناس ارشد بسپارد، هزینهٔ قبلی به مشتری برمی‌گردد و هزینهٔ تازه از اعتبار مشتری نگه داشته می‌شود، بی‌آنکه دوباره از او پرسیده شود." },
    "urgent.deadline_minutes": { name: "مهلت جواب فوری", unit: "دقیقه", what: "اگر کسی تا این زمان درخواست فوری را برندارد، هزینه‌اش برمی‌گردد.", when: "برای درخواست‌های فوری بعدی. مهلت‌های در جریان عوض نمی‌شوند." },
    "plans.priority_per_month": { name: "اولویت مشترک‌ها در ماه", unit: "بار", what: "چند درخواست مشترک در هر ماه طرح جلوی صف می‌رود و فوری‌اش رایگان است.", when: "از همین حالا، برای ماه جاری همهٔ مشترک‌ها هم.", agreed: "مشترک‌هایی که پول این ماه را داده‌اند هم با تعداد تازه حساب می‌شوند.", texts: "در بخش طرح‌های سایت (فارسی و انگلیسی) و در کارت طرح در داشبورد «تا ۴ بار در ماه» نوشته شده." },
    "plans.reminder_days": { name: "یادآوری تمدید طرح", unit: "روز", what: "چند روز مانده به پایان ماه طرح، پیامک یادآوری می‌رود. صفر یعنی بدون یادآوری.", when: "از دور روزانهٔ بعدی. کسی که برای این ماه پیامک گرفته دوباره نمی‌گیرد." },
    "plans.device_changes_per_month": { name: "تغییر رایانه‌های طرح در ماه", unit: "بار", what: "فاصلهٔ بین دو تغییر را تعیین می‌کند، نه تعداد دقیق را: ۳۰ روز تقسیم بر این عدد. مثلاً ۱ یعنی دست‌کم ۳۰ روز و ۲ یعنی دست‌کم ۱۵ روز بعد از تغییر قبلی. صفر یعنی بعد از انتخاب اول، هیچ.", when: "از همین حالا، برای ماه جاری همهٔ مشترک‌ها هم.", agreed: "مشترک‌هایی که پول این ماه را داده‌اند هم با فاصلهٔ تازه حساب می‌شوند.", texts: "در کارت طرح در داشبورد «یک بار در ماه» نوشته شده." },
  }],
  ["کنترل", {
    "separation.strict": { name: "جدا بودن کارهای کنترلی", what: "روشن: دو کاری که همدیگر را کنترل می‌کنند به یک نفر داده نمی‌شوند، جز مدیر بخش. خاموش: با نوشتن دلیل داده می‌شوند.", when: "برای دسترسی‌هایی که از این به بعد داده شوند. کسی که الان هر دو را دارد نگهشان می‌دارد." },
    "cashout.sources": { name: "اعتبار قابل برداشت", what: "مشتری کدام اعتبارها را می‌تواند به پول برگرداند.", when: "از همین حالا، برای اعتبارهایی که مشتری‌ها الان دارند هم. برداشتی که ثبت شده عوض نمی‌شود.", agreed: "با اضافه کردن یک نوع، همهٔ اعتبارهای موجود از آن نوع قابل برداشت می‌شوند. با برداشتن یک نوع، مشتری دیگر نمی‌تواند آن را به پول برگرداند." },
  }],
];
const SOURCES: Record<string, string> = { refund: "اعتبار برگشتی", purchase: "اعتبار خریداری‌شده", plan: "اعتبار طرح ماهانه" };
const n = (v: number) => v.toLocaleString("fa-IR");
const show = (v: Value, unit = ""): string => typeof v === "boolean" ? (v ? "روشن" : "خاموش") : Array.isArray(v) ? Object.keys(SOURCES).filter((s) => v.includes(s)).map((s) => SOURCES[s]).join("، ")
  : unit === "clock" ? `ساعت ${n(v)}` : unit === "٪" ? `${n(v)}٪` : `${n(v)} ${unit}`;
/** The server's own upper end for plain amounts is only what its database can hold. */
const OPEN_END = 2_000_000_000;

function Row({ id, about, line, onSaved }: { id: string; about: About; line: Line; onSaved: () => Promise<unknown> }) {
  const act = useAction();
  const [open, setOpen] = useState(false), [ask, setAsk] = useState(false), [saved, setSaved] = useState(false);
  const [text, setText] = useState(""), [picked, setPicked] = useState<Value>(line.value), [reason, setReason] = useState("");
  const number = typeof line.value === "number", next: Value = number ? num(text) : picked;
  const fits = number ? (next as number) >= line.min! && (next as number) <= line.max! : !Array.isArray(next) || next.length > 0;
  const ok = fits && JSON.stringify(next) !== JSON.stringify(line.value) && reason.trim().length >= 3;
  const edit = (change: () => void) => { change(); setAsk(false); };
  const start = (on: boolean) => { setOpen(on); setAsk(false); setSaved(false); setText(""); setPicked(line.value); setReason(""); act.setError(null); };
  const button = () => document.getElementById(id)?.querySelector<HTMLElement>("button");   // it stays when the form goes, so the focus has a place
  const save = () => void act.run(async () => {
    try { await api(`/api/admin/settings/${id}`, { method: "PUT", json: { value: next, was: line.value, reason: reason.trim() } }); }
    catch (e) { setAsk(false); if (e instanceof ApiError && e.code === "SETTING_CHANGED") await onSaved(); throw e; }   // the new value shows; they decide again
    button()?.focus(); start(false); setSaved(true);
    await onSaved();
  });
  return <li id={id} className="card onsite-row setting">
    <h3>{about.name}</h3>
    <p><strong>{show(line.value, about.unit)}</strong></p>
    <p className="small">{about.what}</p>
    <p className="muted small">{number && <>مجاز: {line.max === OPEN_END ? `از ${n(line.min!)} به بالا` : `${n(line.min!)} تا ${n(line.max!)}`} · </>}معمول: {show(line.normal, about.unit)}</p>
    <p className="muted small">{line.at ? `آخرین تغییر: ${line.by ? faDigits(line.by) : "حساب حذف‌شده"}، ${faDate(line.at)}` : "تا حالا عوض نشده"}</p>
    <p className="small"><b>از کی حساب می‌شود:</b> {about.when}</p>
    {about.agreed && <p className="note warn small"><b>پول یا قرارِ الان را هم عوض می‌کند:</b> {about.agreed}</p>}
    {about.texts && <p className="note small"><b>جای دیگری هم نوشته شده:</b> {about.texts} تغییر اینجا آن متن‌ها را عوض نمی‌کند.</p>}
    <div className="row-actions"><button type="button" className="btn-ghost" aria-expanded={open} aria-label={`تغییر ${about.name}`} onClick={() => { if (!act.busy) start(!open); }}>تغییر</button></div>
    <p className="small" role="status">{saved && "ذخیره شد."}</p>
    {open && <div className="onsite-panel">
      {number && <label className="field"><span>مقدار تازه{about.unit === "clock" ? " (ساعت)" : ` (${about.unit === "٪" ? "درصد" : about.unit})`}</span>
        <input inputMode="numeric" value={text} aria-invalid={!!text && !fits} onChange={(e) => edit(() => setText(e.target.value))} /></label>}
      {!!text && !fits && <p className="why">این عدد در محدودهٔ مجاز نیست.</p>}
      {typeof picked === "boolean" && <label className="field"><span>مقدار تازه</span>
        <select value={String(picked)} onChange={(e) => edit(() => setPicked(e.target.value === "true"))}><option value="true">روشن</option><option value="false">خاموش</option></select></label>}
      {Array.isArray(picked) && <fieldset className="chips"><legend>مقدار تازه</legend>{Object.entries(SOURCES).map(([s, name]) => <label key={s} className="chip">
        <input type="checkbox" checked={picked.includes(s)} onChange={(e) => edit(() => setPicked(Object.keys(SOURCES).filter((x) => (x === s ? e.target.checked : picked.includes(x)))))} />{name}</label>)}</fieldset>}
      <label className="field"><span>دلیل</span><input maxLength={500} value={reason} onChange={(e) => edit(() => setReason(e.target.value))} /></label>
      {ask && ok ? <div className="note warn" role="alert">
        <dl className="old-new"><div><dt>الان</dt><dd>{show(line.value, about.unit)}</dd></div><div><dt>بعد از تغییر</dt><dd>{show(next, about.unit)}</dd></div></dl>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" disabled={act.busy} onClick={save}>تأیید و ذخیره</button>
          <button type="button" className="btn-ghost" onClick={() => setAsk(false)}>انصراف</button>
        </div>
      </div> : <button type="button" className="btn-ghost" disabled={!ok} onClick={() => setAsk(true)}>ادامه</button>}
      <ErrorNote error={act.error} />
    </div>}
  </li>;
}

/** «تنظیمات»: the numbers the whole service runs on, for admins. */
export function AdminSettings() {
  const { hash, key } = useLocation();
  const [lines, setLines] = useState<Record<string, Line> | null>(null);
  const [error, setError] = useState<unknown>(null);
  const load = useCallback(() => api<Record<string, Line>>("/api/admin/settings/details").then((d) => { setLines(d); setError(null); }).catch(setError), []);
  useEffect(() => { void load(); }, [load, key]);   // also when a message leads here while the page is open
  const ready = !!lines;
  useEffect(() => { if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: "center" }); }, [ready, hash, key]);
  return <main>
    <h1>تنظیمات</h1>
    <p className="lead">هر تغییر دلیل می‌خواهد، با نام تو در گزارش فعالیت ثبت می‌شود و مدیرهای کل دیگر در پنل خبردار می‌شوند.</p>
    <p className="small">قیمت هر اعتبار در <Link to="/dashboard/office/prices">خدمات و قیمت اعتبار</Link> است و تعطیلی دفتر در <Link to="/dashboard/office">نمای کلی</Link>.</p>
    <ErrorNote error={error} />
    {!lines && !error && <p className="muted">در حال بارگذاری…</p>}
    {lines && GROUPS.map(([name, keys]) => <section key={name} className="service-group">
      <h2>{name}</h2>
      <ul className="plain">{Object.entries(keys).filter(([id]) => lines[id]).map(([id, about]) => <Row key={id} id={id} about={about} line={lines[id]} onSaved={load} />)}</ul>
    </section>)}
  </main>;
}
