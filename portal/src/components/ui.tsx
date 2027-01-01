import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { CR_STATUS, CUSTOMER_STATUS, errorText, LEAVE_STATUS, REQUEST_STATUS, STATUS, TEAM_STATE } from "../fa";
import { ApiError, exampleDate, faDigits, isoToJalali, jalaliDateTimeToIso, jalaliToIso, latinDigits } from "../api";

export function ErrorNote({ error, texts }: { error: unknown; texts?: Record<string, string> }) {
  if (!error) return null;
  const text = error instanceof ApiError ? texts?.[error.code] ?? errorText(error.code, error.status) : "مشکلی پیش آمد؛ دوباره امتحان کن.";
  return <div className="note bad" role="alert">{text}</div>;
}

/** Line icons (same 24 px, 1.8 stroke style as the public site). Decorative: the text beside them carries the meaning. */
const ICONS = {
  inbox: <><path d="M3 13l2.5-7.5A2 2 0 0 1 7.4 4h9.2a2 2 0 0 1 1.9 1.5L21 13" /><path d="M3 13v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5h-5.5a2.5 2.5 0 0 1-5 0z" /></>,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.5" cy="6" r="1" /><circle cx="4.5" cy="12" r="1" /><circle cx="4.5" cy="18" r="1" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 20c1-4 4-6 8-6s7 2 8 6" /></>,
  wrench: <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3.5 17.5a2 2 0 0 0 3 3l5.8-5.8a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z" />,
  calendar: <><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 10h17M8 3v4M16 3v4" /></>,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  history: <><path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5" /><path d="M4 4v4.5h4.5M12 8v4l2.5 1.5" /></>,
  shield: <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />,
  alert: <><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17v.5" /></>,
  phone: <><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  locate: <><circle cx="12" cy="12" r="2.5" /><circle cx="12" cy="12" r="6.5" /><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  more: <><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></>,
} satisfies Record<string, ReactNode>;
export type IconName = keyof typeof ICONS;
export function Icon({ name }: { name: IconName }) {
  return <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>;
}

export function Card({ title, icon, children }: { title?: ReactNode; icon?: IconName; children: ReactNode }) {
  return <section className="card">{title && <h2>{icon && <Icon name={icon} />}{title}</h2>}{children}</section>;
}

/** `ref` for what takes the place of a pressed button, so the keyboard isn't lost with it. Outside components: the same function each time, so it runs once. */
export const focusOnShow = (el: HTMLElement | null) => el?.focus();

/** Empty list: an icon, one line of what is missing, and optionally the next step (a button or link). */
export function EmptyState({ icon = "inbox", title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return <div className="empty"><Icon name={icon} /><strong>{title}</strong>{children && <p>{children}</p>}</div>;
}

/** DES-23: user-written text at a readable line length; past `limit` characters it is clamped with «نمایش بیشتر». */
export function LongText({ text, limit = 300 }: { text: string; limit?: number }) {
  const [open, setOpen] = useState(false);
  const long = text.length > limit;
  return <>
    <p className={`user-text long-text${long && !open ? " clamped" : ""}`}>{text}</p>
    {long && <button type="button" className="btn-ghost more-text" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "نمایش کمتر" : "نمایش بیشتر"}</button>}
  </>;
}

/** DES-26: six one-digit boxes. A pasted or auto-filled code (any box) is spread over the boxes; Persian digits become Latin. */
export function CodeInput({ value, onChange, label = "کد", autoFocus }: { value: string; onChange: (v: string) => void; label?: string; autoFocus?: boolean }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] ?? "");
  const put = (i: number, raw: string) => {
    const d = latinDigits(raw).replace(/\D/g, "");
    if (!d) { onChange(digits.map((x, k) => (k === i ? "" : x)).join("").trimEnd()); return; }
    const next = [...digits];
    for (let k = 0; k < d.length && i + k < 6; k++) next[i + k] = d[k];
    onChange(next.join(""));
    refs.current[Math.min(i + d.length, 5)]?.focus();
  };
  return (
    <div className="code-boxes" role="group" aria-label={label} dir="ltr">
      {digits.map((d, i) => <input key={i} ref={(el) => { refs.current[i] = el; }} type="text" inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"}
        aria-label={`رقم ${faDigits(i + 1)} از ۶`} value={d} autoFocus={autoFocus && i === 0} onFocus={(e) => e.target.select()}
        onChange={(e) => put(i, e.target.value)}
        onKeyDown={(e) => { if (e.key === "Backspace" && !d && i > 0) refs.current[i - 1]?.focus(); }} />)}
    </div>
  );
}

/** Jalali date and 24-hour time as two text fields (the browser's own picker is English). `what` completes the labels: «تاریخ مصاحبه», «ساعت مصاحبه». */
export function JalaliDateTime({ what, date, time, onChange, required, hint }: { what: string; date: string; time: string; onChange: (v: { date: string; time: string }) => void; required?: boolean; hint?: string }) {
  const bad = (date.trim() !== "" || time.trim() !== "") && jalaliDateTimeToIso(date, time) === null;
  const star = required ? <em className="req" aria-hidden="true"> *</em> : null;
  return <>
    <div className="grid2">
      <label className="field"><span>تاریخ {what}{star}</span>
        <input type="text" dir="ltr" inputMode="numeric" required={required} placeholder={latinDigits(exampleDate())} value={date} onChange={(e) => onChange({ date: e.target.value, time })} /></label>
      <label className="field"><span>ساعت {what}{star}</span>
        <input type="text" dir="ltr" inputMode="numeric" required={required} placeholder="09:30" value={time} onChange={(e) => onChange({ date, time: e.target.value })} /></label>
    </div>
    <p className={bad ? "why bad-text" : "why"}>{bad ? `تاریخ یا ساعت را درست وارد کن؛ مثل ${exampleDate()} و ۰۹:۳۰.` : hint ?? `تاریخ شمسی و ساعت ۲۴ ساعته، به وقت تهران؛ مثل ${exampleDate()} و ۰۹:۳۰.`}</p>
  </>;
}

/** A date typed in Jalali; reports the ISO date (or "" when cleared) only when the text is a real date. `strict`: a wrong text reports "" too, for forms where the date before it must not be sent. */
export function JalaliDateFilter({ label, value, onChange, strict }: { label: string; value: string; onChange: (iso: string) => void; strict?: boolean }) {
  const [text, setText] = useState(() => (value ? isoToJalali(value) : ""));
  useEffect(() => { if (value !== (jalaliToIso(text) ?? "") && (value || text.trim() === "")) setText(value ? isoToJalali(value) : ""); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const bad = text.trim() !== "" && jalaliToIso(text) === null;
  return <label className="field"><span>{label}</span>
    <input type="text" dir="ltr" inputMode="numeric" placeholder={latinDigits(exampleDate())} value={text} aria-invalid={bad || undefined}
      onChange={(e) => { setText(e.target.value); const t = e.target.value.trim(); if (!t) onChange(""); else { const iso = jalaliToIso(t); if (iso || strict) onChange(iso ?? ""); } }} />
    {bad && <span className="why bad-text">تاریخ را درست وارد کن؛ مثل {exampleDate()}.</span>}</label>;
}

/** DES-17: grey placeholder cards while a list loads (static: the portal has no looping animation). */
export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div role="status" aria-label="در حال بارگذاری" aria-busy="true">{Array.from({ length: rows }, (_, i) =>
    <div className="card skel" key={i}><span /><span /><span /></div>)}</div>;
}

/** DES-17: a failed load as a card with the one next step. */
export function ErrorCard({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return <section className="card"><ErrorNote error={error} /><button type="button" className="btn-ghost" onClick={onRetry}>تلاش دوباره</button></section>;
}

/** DES-27: the one status badge. Domain picks the wording and the tone map; colour is never the only signal (the word is always shown). */
type Tone = "new" | "work" | "wait" | "appt" | "ok" | "cancel" | "bad";
const STATUS_DOMAINS: Record<string, { label: Record<string, string>; tone: Record<string, Tone> }> = {
  request: { label: REQUEST_STATUS, tone: { new: "new", assigned: "work", in_progress: "work", waiting_customer: "wait", appointment_scheduled: "appt", awaiting_choice: "wait", resolved: "ok", cancelled: "cancel", escalated: "bad" } },
  customer: { label: CUSTOMER_STATUS, tone: { new: "new", assigned: "work", in_progress: "work", waiting_customer: "wait", appointment_scheduled: "appt", awaiting_choice: "wait", resolved: "ok", cancelled: "cancel", escalated: "bad" } },
  application: { label: STATUS, tone: { contact_unverified: "cancel", draft: "cancel", submitted: "new", under_review: "work", info_requested: "wait", approved: "ok", rejected: "bad", suspended: "bad", revoked: "bad", withdrawn: "cancel" } },
  leave: { label: LEAVE_STATUS, tone: { pending: "wait", approved: "ok", rejected: "bad", cancelled: "cancel" } },
  team: { label: TEAM_STATE, tone: { available: "ok", busy: "work", away: "wait", on_leave: "appt", day_off: "cancel", offline: "cancel" } },
  change: { label: CR_STATUS, tone: { open: "new", approved: "ok", rejected: "bad", withdrawn: "cancel" } },
};
export function StatusBadge({ domain, status, label }: { domain: keyof typeof STATUS_DOMAINS; status: string; label?: ReactNode }) {
  const d = STATUS_DOMAINS[domain];
  return <span className={`badge tone-${d.tone[status] ?? "cancel"}`} data-status={status}>{label ?? d.label[status] ?? status}</span>;
}

/** Online-technicians pill for the header (public count, never names). Renders nothing until a number arrives. */
export function OnlinePill() {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => fetch("/api/presence").then((r) => (r.ok ? r.json() : null)).then((j) => { if (live && typeof j?.online === "number") setN(j.online); }).catch(() => {});
    load();
    const t = setInterval(load, 60_000);
    window.addEventListener("presence-change", load);   // the availability switch just changed: count again now, not at the next minute
    return () => { live = false; clearInterval(t); window.removeEventListener("presence-change", load); };
  }, []);
  return n === null ? null : <span className="pill-online" data-n={n} title="کارشناس‌های آنلاین">{n.toLocaleString("fa-IR")} آنلاین</span>;
}

interface AskOptions { title: string; message?: ReactNode; confirmLabel: string; destructive?: boolean }
/** DES-31: replaces window.confirm. `const { confirm, dialog } = useConfirm()`; render `{dialog}` once; `if (await confirm({...})) ...`. */
export function useConfirm() {
  const [ask, setAsk] = useState<(AskOptions & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback((o: AskOptions) => new Promise<boolean>((resolve) => setAsk({ ...o, resolve })), []);
  const close = (v: boolean) => { ask?.resolve(v); setAsk(null); };
  return { confirm, dialog: ask ? <ConfirmDialog {...ask} onClose={close} /> : null };
}

function ConfirmDialog({ title, message, confirmLabel, destructive, onClose }: AskOptions & { onClose: (v: boolean) => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();   // the safe choice has focus first
    return () => before?.focus?.();
  }, []);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.stopPropagation(); onClose(false); }
    if (e.key === "Tab") {   // two buttons: keep Tab inside the dialog
      const [first, last] = [confirmRef.current, cancelRef.current];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
  };
  return (
    <div className="dialog-back" onClick={(e) => { if (e.target === e.currentTarget) onClose(false); }} onKeyDown={onKey}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlgT" aria-describedby={message ? "dlgM" : undefined}>
        <h2 id="dlgT">{title}</h2>
        {message && <p id="dlgM">{message}</p>}
        <div className="row">
          <button type="button" ref={confirmRef} className={destructive ? "btn-danger" : "btn-primary"} onClick={() => onClose(true)}>{confirmLabel}</button>
          <button type="button" ref={cancelRef} className="btn-ghost" onClick={() => onClose(false)}>انصراف</button>
        </div>
      </div>
    </div>
  );
}

/** Runs an async action with a busy flag and error capture. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true); setError(null);
    try { return await fn(); } catch (e) { setError(e); return undefined; } finally { setBusy(false); }
  }
  return { busy, error, run, setError };
}

const THEMES = ["auto", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const THEME_NAME: Record<Theme, string> = { auto: "خودکار", light: "روشن", dark: "تیره" };
const THEME_ICON: Record<Theme, ReactNode> = {
  auto: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" /></>,
  light: <><circle cx="12" cy="12" r="4" /><path d="M12 2.4v2.2M12 19.4v2.2M2.4 12h2.2M19.4 12h2.2M5 5l1.6 1.6M17.4 17.4 19 19M19 5l-1.6 1.6M6.6 17.4 5 19" /></>,
  dark: <path d="M20.6 14.4A8.6 8.6 0 0 1 9.6 3.4a8.6 8.6 0 1 0 11 11z" />,
};

/** Theme switch: auto (device) → light → dark, remembered in this browser; unknown stored values count as auto. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => {
    try { const t = localStorage.getItem("portal-theme"); return THEMES.includes(t as Theme) ? (t as Theme) : "auto"; } catch { return "auto"; }
  });
  useEffect(() => {
    if (theme === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("portal-theme", theme); } catch { /* storage unavailable */ }
  }, [theme]);
  const label = `حالت نمایش: ${THEME_NAME[theme]}`;
  return (
    <button type="button" className="icon-btn" aria-label={label} title={label}
      onClick={() => setTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length])}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">{THEME_ICON[theme]}</svg>
    </button>
  );
}

/** Development-only: shows the simulated SMS/email the backend stored instead of sending. */
/** Shown 2 minutes after it mounts; mount it only while a sent code is pending (a new send remounts it). */
export function NoCodeHint() {
  const [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 120_000); return () => clearTimeout(t); }, []);
  return late ? <p className="muted small">کد نرسید؟ اگر این شماره قبلاً در سایت ثبت شده، با پشتیبانی تماس بگیر.</p> : null;
}

/** The filters of a list; on a phone behind a button (styles.css) that says how many of `values` are on. */
export function Filters({ values, children }: { values: string[]; children: ReactNode }) {
  const [open, setOpen] = useState(false), id = useId(), on = values.filter(Boolean).length;
  return <>
    <button type="button" className="btn-ghost filters-fold" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>فیلترها{on > 0 && ` (${on.toLocaleString("fa-IR")})`}</button>
    <div className="filters" id={id}>{children}</div>
  </>;
}

/** The link inside a development email (the body is Persian text around it). */
export const linkIn = (body: string) => body.match(/https?:\/\/\S+/)?.[0];

export function DevMessages({ phone, refreshKey }: { phone?: string; refreshKey?: number }) {
  const [items, setItems] = useState<{ channel: string; subject: string; body: string; createdAt: string }[] | null>(null);
  useEffect(() => {
    if (!import.meta.env.DEV) return; // C-23: the route exists only in development; production never asks
    const q = phone ? `?phone=${encodeURIComponent(phone)}` : "";
    fetch(`/api/dev/outbox/mine${q}`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null)).then(setItems).catch(() => setItems(null));
  }, [phone, refreshKey]);
  if (!items || items.length === 0) return null;
  return (
    <div className="note dev" aria-live="polite">
      <strong>پیام‌های آزمایشی</strong> — در نسخهٔ واقعی این‌ها با پیامک یا ایمیل می‌رسند. چیزی فرستاده نشده است.
      <ul className="small">
        {items.map((m, i) => (
          <li key={i}>{m.channel === "sms" ? "پیامک" : "ایمیل"}: {m.subject} — {linkIn(m.body)
            ? <a href={linkIn(m.body)}>باز کردن پیوند</a> : <span className="mono">{m.body}</span>}</li>
        ))}
      </ul>
    </div>
  );
}
