import { useEffect, useState, type ReactNode } from "react";
import { errorText } from "../fa";
import { ApiError } from "../api";

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const text = error instanceof ApiError ? errorText(error.code, error.status) : "مشکلی پیش آمد؛ دوباره امتحان کن.";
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

export function ThemeToggle() {
  const [theme, setTheme] = useState<string>(() => { try { return localStorage.getItem("portal-theme") ?? "auto"; } catch { return "auto"; } });
  useEffect(() => {
    if (theme === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem("portal-theme", theme); } catch { /* storage unavailable */ }
  }, [theme]);
  const next = theme === "auto" ? "light" : theme === "light" ? "dark" : "auto";
  const label = { auto: "خودکار", light: "روشن", dark: "تیره" }[theme] ?? "خودکار";
  return <button type="button" className="btn-ghost" onClick={() => setTheme(next)} aria-label={`حالت نمایش: ${label}`} title="تغییر حالت نمایش">نمایش: {label}</button>;
}

/** Development-only: shows the simulated SMS/email the backend stored instead of sending. */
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
