/** Thin fetch wrapper. Same origin (Vite proxies /api), cookies included; errors carry the server's code. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, public body: unknown) { super(code); }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(path, {
    credentials: "include",
    ...rest,
    headers: json !== undefined ? { "Content-Type": "application/json", ...headers } : headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) {
    const b = body as { message?: unknown; code?: string } | null;
    // Better Auth sends {code, message: English text}; our own API sends the code in `message`.
    const code = typeof b?.code === "string" ? b.code : typeof b?.message === "string" ? b.message : `HTTP_${res.status}`;
    throw new ApiError(res.status, code, body);
  }
  return body as T;
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

/** Persian/Arabic digits → Latin, for phone numbers and codes typed on Persian keyboards. */
export function latinDigits(s: string): string {
  return s.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function faDigits(s: string | number): string {
  return String(s).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
}

export function faDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("fa-IR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tehran" });
}

/** When a leave really ends: the approved early end, else start + hours (mirrors the server's endOf). */
export function leaveEndMs(l: { startsAt: string; hours: number; endedAt: string | null }): number {
  return l.endedAt ? new Date(l.endedAt).getTime() : new Date(l.startsAt).getTime() + l.hours * 3_600_000;
}

export function faTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Tehran" });
}

/** DES-11: a waiting time in days, hours or minutes (two units at most), never raw minutes. */
export function faAge(m: number): string {
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), r = m % 60;
  return faDigits(d > 0 ? `${d} روز${h ? ` و ${h} ساعت` : ""}` : h > 0 ? `${h} ساعت${r ? ` و ${r} دقیقه` : ""}` : `${r} دقیقه`);
}
/** Urgency of a waiting request: under 15 minutes neutral, up to an hour warn, longer bad. */
export const ageTier = (m: number): "" | "warn" | "bad" => (m >= 60 ? "bad" : m >= 15 ? "warn" : "");
