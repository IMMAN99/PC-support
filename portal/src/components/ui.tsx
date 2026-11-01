import { useEffect, useState, type ReactNode } from "react";
import { errorText } from "../fa";
import { ApiError } from "../api";

export function ErrorNote({ error, texts }: { error: unknown; texts?: Record<string, string> }) {
  if (!error) return null;
  const text = error instanceof ApiError ? texts?.[error.code] ?? errorText(error.code, error.status) : "مشکلی پیش آمد؛ دوباره امتحان کن.";
  return <div className="note bad" role="alert">{text}</div>;
}

export function Card({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return <section className="card">{title && <h2>{title}</h2>}{children}</section>;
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

export function DevMessages({ phone, refreshKey }: { phone?: string; refreshKey?: number }) {
  const [items, setItems] = useState<{ channel: string; subject: string; body: string; createdAt: string }[] | null>(null);
  useEffect(() => {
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
          <li key={i}>{m.channel === "sms" ? "پیامک" : "ایمیل"}: {m.subject} — {m.body.startsWith("http")
            ? <a href={m.body}>باز کردن پیوند</a> : <span className="mono">{m.body}</span>}</li>
        ))}
      </ul>
    </div>
  );
}
