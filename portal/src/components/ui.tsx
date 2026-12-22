import { Children, isValidElement, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CR_STATUS, CUSTOMER_STATUS, errorText, LEAVE_STATUS, REQUEST_STATUS, STATUS } from "../fa";
import { ApiError, exampleDate, faDigits, isoToJalali, jalaliDateTimeToIso, jalaliToIso, latinDigits } from "../api";
import { Button, Dialog, Input, SegmentedControl, Select } from "glisse";
import type { SegmentedControlProps, SelectProps } from "glisse";
import { Link } from "react-router";
import { markOrder, rowKeys } from "../../../assets/glisse-rtl";
import { applyTheme, readPref, storePref, THEMES, type ThemePref } from "../theme";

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
  next: <path d="M14.5 5.5L8 12l6.5 6.5" />,
  back: <path d="M9.5 5.5L16 12l-6.5 6.5" />,
  more: <><circle cx="5" cy="12" r="1.2" /><circle cx="12" cy="12" r="1.2" /><circle cx="19" cy="12" r="1.2" /></>,
} satisfies Record<string, ReactNode>;
export type IconName = keyof typeof ICONS;
export function Icon({ name }: { name: IconName }) {
  return <svg className="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>;
}

export function Card({ title, icon, children }: { title?: ReactNode; icon?: IconName; children: ReactNode }) {
  return <section className="card">{title && <h2>{icon && <Icon name={icon} />}{title}</h2>}{children}</section>;
}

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
    {long && <Button className="more-text" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "نمایش کمتر" : "نمایش بیشتر"}</Button>}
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
        <Input size="lg" type="text" dir="ltr" inputMode="numeric" required={required} placeholder={latinDigits(exampleDate())} value={date} onValueChange={(v) => onChange({ date: v, time })} /></label>
      <label className="field"><span>ساعت {what}{star}</span>
        <Input size="lg" type="text" dir="ltr" inputMode="numeric" required={required} placeholder="09:30" value={time} onValueChange={(v) => onChange({ date, time: v })} /></label>
    </div>
    <p className={bad ? "why bad-text" : "why"}>{bad ? `تاریخ یا ساعت را درست وارد کن؛ مثل ${exampleDate()} و ۰۹:۳۰.` : hint ?? `تاریخ شمسی و ساعت ۲۴ ساعته، به وقت تهران؛ مثل ${exampleDate()} و ۰۹:۳۰.`}</p>
  </>;
}

/** A filter date typed in Jalali; reports the ISO date (or "" when cleared) only when the text is a real date. */
export function JalaliDateFilter({ label, value, onChange }: { label: string; value: string; onChange: (iso: string) => void }) {
  const [text, setText] = useState(() => (value ? isoToJalali(value) : ""));
  useEffect(() => { if (value !== (jalaliToIso(text) ?? "") && (value || text.trim() === "")) setText(value ? isoToJalali(value) : ""); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const bad = text.trim() !== "" && jalaliToIso(text) === null;
  return <label className="field"><span>{label}</span>
    <Input size="lg" type="text" dir="ltr" inputMode="numeric" placeholder={latinDigits(exampleDate())} value={text} aria-invalid={bad || undefined}
      onValueChange={(v) => { setText(v); const t = v.trim(); if (!t) onChange(""); else { const iso = jalaliToIso(t); if (iso) onChange(iso); } }} />
    {bad && <span className="why bad-text">تاریخ را درست وارد کن؛ مثل {exampleDate()}.</span>}</label>;
}

/** DES-17: grey placeholder cards while a list loads (static: the portal has no looping animation). */
export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div role="status" aria-label="در حال بارگذاری" aria-busy="true">{Array.from({ length: rows }, (_, i) =>
    <div className="card skel" key={i}><span /><span /><span /></div>)}</div>;
}

/** DES-17: a failed load as a card with the one next step. */
export function ErrorCard({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return <section className="card"><ErrorNote error={error} /><Button onClick={onRetry}>تلاش دوباره</Button></section>;
}

/** DES-27: the one status badge. Domain picks the wording and the tone map; colour is never the only signal (the word is always shown). */
type Tone = "new" | "work" | "wait" | "appt" | "ok" | "cancel" | "bad";
const STATUS_DOMAINS: Record<string, { label: Record<string, string>; tone: Record<string, Tone> }> = {
  request: { label: REQUEST_STATUS, tone: { new: "new", assigned: "work", in_progress: "work", waiting_customer: "wait", appointment_scheduled: "appt", resolved: "ok", cancelled: "cancel", escalated: "bad" } },
  customer: { label: CUSTOMER_STATUS, tone: { new: "new", assigned: "work", in_progress: "work", waiting_customer: "wait", appointment_scheduled: "appt", resolved: "ok", cancelled: "cancel", escalated: "bad" } },
  application: { label: STATUS, tone: { contact_unverified: "cancel", draft: "cancel", submitted: "new", under_review: "work", info_requested: "wait", approved: "ok", rejected: "bad", suspended: "bad", revoked: "bad", withdrawn: "cancel" } },
  leave: { label: LEAVE_STATUS, tone: { pending: "wait", approved: "ok", rejected: "bad", cancelled: "cancel" } },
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
  // Glisse Dialog (a native modal <dialog>): focus starts on the first button, the safe «انصراف»; Escape or a press outside answers no.
  // It is unmounted the moment it is answered, so the page is never held by a closing animation.
  return (
    <Dialog open role="alertdialog" onOpenChange={(o) => { if (!o) onClose(false); }} title={title} description={message}
      actions={<>
        <Button onClick={() => onClose(false)}>انصراف</Button>
        <Button variant="filled" destructive={destructive} onClick={() => onClose(true)}>{confirmLabel}</Button>
      </>} />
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

type Theme = ThemePref;
const THEME_NAME: Record<Theme, string> = { auto: "خودکار", light: "روشن", dark: "تیره" };
const THEME_ICON: Record<Theme, ReactNode> = {
  auto: <><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" /></>,
  light: <><circle cx="12" cy="12" r="4" /><path d="M12 2.4v2.2M12 19.4v2.2M2.4 12h2.2M19.4 12h2.2M5 5l1.6 1.6M17.4 17.4 19 19M19 5l-1.6 1.6M6.6 17.4 5 19" /></>,
  dark: <path d="M20.6 14.4A8.6 8.6 0 0 1 9.6 3.4a8.6 8.6 0 1 0 11 11z" />,
};

/** Theme switch: auto (device) → light → dark, remembered in this browser; unknown stored values count as auto. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readPref);
  useEffect(() => { applyTheme(theme); storePref(theme); }, [theme]);
  const label = `حالت نمایش: ${THEME_NAME[theme]}`;
  return (
    <Button className="icon-btn" aria-label={label} title={label}
      icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">{THEME_ICON[theme]}</svg>}
      onClick={() => setTheme(THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length])} />
  );
}

/** Development-only: shows the simulated SMS/email the backend stored instead of sending. */
/** Shown 2 minutes after it mounts; mount it only while a sent code is pending (a new send remounts it). */
export function NoCodeHint() {
  const [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 120_000); return () => clearTimeout(t); }, []);
  return late ? <p className="muted small">کد نرسید؟ اگر این شماره قبلاً در سایت ثبت شده، با پشتیبانی تماس بگیر.</p> : null;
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


/** Glisse Select that keeps the <option> children call sites already use (Glisse itself takes an `items` array). */
export function PSelect({ children, ...rest }: Omit<SelectProps, "items"> & { children?: ReactNode }) {
  const text = (n: ReactNode): string => Children.toArray(n).map((c) => (typeof c === "string" || typeof c === "number" ? String(c) : isValidElement(c) ? text((c.props as { children?: ReactNode }).children) : "")).join("");
  const items: { value: string; label: string }[] = [];
  const walk = (nodes: ReactNode) => Children.forEach(nodes, (c) => {
    if (!isValidElement(c)) return;
    const pr = c.props as { value?: string | number; children?: ReactNode };
    if (c.type === "option") { const label = text(pr.children); items.push({ value: pr.value != null ? String(pr.value) : label, label }); }
    else walk(pr.children);
  });
  walk(children);
  return <Select items={items} {...rest} />;
}

/** Glisse SegmentedControl for right-to-left pages: it runs left-to-right with its items reversed (why: assets/glisse-rtl.ts). */
export function Segmented({ items, ...rest }: SegmentedControlProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => markOrder(ref.current, true));
  return <SegmentedControl ref={ref} size="lg" {...rest} dir="ltr" onKeyDownCapture={rowKeys(true)} items={[...items].reverse().map((i) => ({ ...i, label: <bdi dir="rtl">{i.label}</bdi> }))} />;
}

/** The way back to a list: the arrow points to where the reader came from (right in Persian). */
export function BackLink({ to, children = "بازگشت" }: { to: string; children?: ReactNode }) {
  return <p className="small"><Link to={to} className="arrow-link"><Icon name="back" />{children}</Link></p>;
}
