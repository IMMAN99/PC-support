import { solveHumanCheck } from "./humanCheck";

/** Thin fetch wrapper. Same origin (Vite proxies /api), cookies included; errors carry the server's code. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, public body: unknown) { super(code); }
}

type Init = RequestInit & { json?: unknown; humanCheck?: boolean };
export interface SkipAnswer { reason: string; code: string }
let askSkip: ((rules: string[], wrongCode: boolean) => Promise<SkipAnswer | null>) | null = null;
/** The dialog (components/OwnerSkip.tsx) that asks an owner for a reason and an app code. Returns its own clean-up. */
export function onOwnerSkip(ask: NonNullable<typeof askSkip>): () => void { askSkip = ask; return () => { if (askSkip === ask) askSkip = null; }; }

/** Every call goes through here, so one place covers every button: an owner refused by a safety rule may write a reason and send the action again. */
export async function api<T = unknown>(path: string, init: Init = {}): Promise<T> {
  try { return await call<T>(path, init); }
  catch (refused) {
    if (!(refused instanceof ApiError) || !refused.code.startsWith("OWNER_SKIP:") || !askSkip) throw refused;
    for (let wrong = false; ; wrong = true) {
      const a: SkipAnswer | null = await askSkip(refused.code.slice(11).split(","), wrong);
      if (!a) throw refused;
      try { return await call<T>(path, { ...init, headers: { ...init.headers, "x-owner-skip-reason": encodeURIComponent(a.reason), "x-owner-skip-code": a.code } }); }
      catch (e) { if (!(e instanceof ApiError && e.code === "OWNER_SKIP_CODE_WRONG")) throw e; }
    }
  }
}

async function call<T>(path: string, init: Init): Promise<T> {
  const { humanCheck, ...rest } = init;
  let token = humanCheck ? await solveHumanCheck() : null;
  for (let retried = false; ; retried = true) {
    try { return await send<T>(path, rest, token); }
    catch (e) {
      // One retry with a fresh puzzle (also when the call had no humanCheck option: the server asked for one): a bad/used/expired one, or the staff sign-in step-up.
      const code = e instanceof ApiError ? e.code : "";
      if (retried || (code !== "HUMAN_CHECK_FAILED" && !(code === "HUMAN_CHECK_REQUIRED" && !token))) throw e;
      token = await solveHumanCheck();
    }
  }
}

export async function send<T>(path: string, init: RequestInit & { json?: unknown }, token: string | null): Promise<T> {
  const { json, headers, ...rest } = init;
  const res = await fetch(path, {
    credentials: "include",
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { "x-human-check": token } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) {
    if (res.status === 401 && path !== "/api/me") window.dispatchEvent(new Event("signed-out"));   // heard by InsideBar, which asks /api/me itself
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

/** «شنبه ۵ دی» for a Gregorian ISO date. */
export function faDay(iso: string): string {
  const noon = new Date(`${iso}T12:00:00Z`), part = (o: Intl.DateTimeFormatOptions) => noon.toLocaleDateString("fa-IR", { ...o, timeZone: "UTC" });
  return `${part({ weekday: "long" })} ${part({ day: "numeric" })} ${part({ month: "long" })}`;
}
/** The Tehran day of a moment (or `days` later), as an ISO date; +03:30 all year. */
export const tehranIso = (at: number, days = 0): string => new Date(at + 3.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

/** A Gregorian ISO date (2026-11-14) as the Jalali text people type and read (1405/08/23). */
export function isoToJalali(iso: string): string {
  const [m, d, y] = JALALI_FMT.format(Date.parse(`${iso}T12:00:00Z`)).replace(/\D+$/, "").split("/");
  return `${y}/${m.padStart(2, "0")}/${d.padStart(2, "0")}`;
}
/** Tomorrow's Jalali date (Persian digits, 1405/09/13 style) so hint examples are never in the past. */
export function exampleDate(now = Date.now()): string {
  return faDigits(isoToJalali(new Date(now + 86_400_000).toISOString().slice(0, 10)));
}
/** A typed Jalali date plus a 24-hour time (Tehran, +03:30 all year) as an ISO timestamp, or null when either is not valid. */
export function jalaliDateTimeToIso(date: string, time: string): string | null {
  const iso = jalaliToIso(date), clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(latinDigits(time.trim()));
  return iso && clock ? `${iso}T${clock[1].padStart(2, "0")}:${clock[2]}:00+03:30` : null;
}

/** DES-25: the public site's address when the portal runs on portal.<site> (production); null on any other host (local dev). */
export function siteUrl(l: { protocol: string; hostname: string; port: string } = window.location): string | null {
  return l.hostname.startsWith("portal.") ? `${l.protocol}//${l.hostname.slice(7)}${l.port ? `:${l.port}` : ""}/` : null;
}

/** DES-21: «۳ ساعت پیش» for a timestamp (30 days or older: the full date; a time slightly in the future counts as now). */
export function faRelative(iso: string, now = Date.now()): string {
  const m = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (m < 1) return "همین حالا";
  if (m < 60) return faDigits(`${m} دقیقه پیش`);
  if (m < 1440) return faDigits(`${Math.floor(m / 60)} ساعت پیش`);
  if (m < 43_200) return faDigits(`${Math.floor(m / 1440)} روز پیش`);
  return faDate(iso);
}

/** DES-11: a waiting time in days, hours or minutes (two units at most), never raw minutes. */
export function faAge(m: number): string {
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), r = m % 60;
  return faDigits(d > 0 ? `${d} روز${h ? ` و ${h} ساعت` : ""}` : h > 0 ? `${h} ساعت${r ? ` و ${r} دقیقه` : ""}` : `${r} دقیقه`);
}
/** Urgency of a waiting request: under 15 minutes neutral, up to an hour warn, longer bad. */
export const ageTier = (m: number): "" | "warn" | "bad" => (m >= 60 ? "bad" : m >= 15 ? "warn" : "");

const JALALI_FMT = new Intl.DateTimeFormat("en-US-u-ca-persian-nu-latn", { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" });
/** DES-16: a Jalali date typed as 1405/08/23 (Persian or Latin digits, / or -) to a Gregorian ISO date, or null when it is not a real date. */
export function jalaliToIso(text: string): string | null {
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(latinDigits(text.trim()));
  if (!m) return null;
  const [jy0, jm, jd] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
  const jy = jy0 + 1595;   // the common 33-year arithmetic conversion
  let days = -355668 + 365 * jy + Math.floor(jy / 33) * 8 + Math.floor(((jy % 33) + 3) / 4) + jd + (jm < 7 ? (jm - 1) * 31 : (jm - 7) * 30 + 186);
  let gy = 400 * Math.floor(days / 146097);
  days %= 146097;
  if (days > 36524) { gy += 100 * Math.floor(--days / 36524); days %= 36524; if (days >= 365) days++; }
  gy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) { gy += Math.floor((days - 1) / 365); days = (days - 1) % 365; }
  const gl = [31, (gy % 4 === 0 && gy % 100 !== 0) || gy % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let gm = 0, gd = days + 1;
  while (gd > gl[gm]) gd -= gl[gm++];
  const t = Date.UTC(gy, gm, gd, 12);
  // a day that does not exist (31 Shahrivar, 30 Esfand of a common year) comes back as another date: reject it
  const [pm, pd, py] = JALALI_FMT.format(t).replace(/\D+$/, "").split("/").map(Number);
  return py === jy0 && pm === jm && pd === jd ? new Date(t).toISOString().slice(0, 10) : null;
}

/** First-job discount, credits off per service in their order: `percent` of each until `left` is used up. As the server (backend/src/jobs/jobs.ts linesOff). */
export function linesOff(list: number[], percent: number, left: number): number[] {
  return list.map((c) => { const off = Math.min(Math.floor(c * percent / 100), left); left -= off; return off; });
}
