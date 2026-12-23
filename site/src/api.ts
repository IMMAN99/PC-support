/* Every call to the server goes through here. Same rules as the live page (assets/js/site/app.js: apiCall, apiErrorMessageKey);
   test/request.test.tsx compares the error rules with that file. */
import worker from "../../assets/js/site/human-check-worker.js?url&no-inline";

interface HumanCheck { POSHTIBAN_CONFIG?: { humanCheckWorker: string }; humanCheckedCall(base: string, send: (header: string) => Promise<Reply>): Promise<Reply> }
export interface Reply { status: number; data: any }
export interface Failure { timedOut?: boolean; aborted?: boolean; networkError?: boolean; offlineHint?: boolean }

/** False when the page is opened as a file. */
export const web = typeof location !== "undefined" && /^https?:$/.test(location.protocol);
/** Same origin over http(s); opened as a file there is no server, and nothing is sent. */
const BASE = web ? "" : null;
/** The portal's address: set at build time, or the local portal beside a local site. */
export const PORTAL: string | null = (import.meta.env.VITE_PORTAL_URL as string | undefined)?.replace(/\/$/, "") ?? (web && /^(127\.0\.0\.1|localhost)$/.test(location.hostname) ? "http://127.0.0.1:5173" : null);

async function request(path: string, body?: unknown, human?: string): Promise<Reply> {
  const stop = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; stop.abort(); }, 10_000);
  try {
    const r = await fetch(BASE + path, {
      method: body === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store", signal: stop.signal,
      headers: { Accept: "application/json", ...(body !== undefined && { "Content-Type": "application/json" }), ...(human && { "x-human-check": human }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json().catch(() => null) };
  } catch (e) {
    const aborted = (e as Error)?.name === "AbortError";
    throw Object.assign(new Error("CALL_FAILED"), { timedOut, aborted: aborted && !timedOut, networkError: !aborted && e instanceof TypeError, offlineHint: navigator.onLine === false } satisfies Failure);
  } finally { clearTimeout(timer); }
}

/** Throws a Failure when no answer came. `human`: solves the human check first (the shared assets/js/site/human-check.js). */
export async function call(path: string, body?: unknown, human = false): Promise<Reply> {
  if (BASE === null) throw Object.assign(new Error("NO_API"), { networkError: true } satisfies Failure);
  if (!human) return request(path, body);
  const w = window as unknown as HumanCheck;
  w.POSHTIBAN_CONFIG = { humanCheckWorker: worker };
  await import("../../assets/js/site/human-check.js");
  return w.humanCheckedCall(BASE, (header) => request(path, body, header));
}

const CODES: Record<string, string> = { PHONE_CODE_REQUIRED: "api.error.auth", NOT_FOUND: "api.error.notfound", CUSTOMERS_ONLY: "api.error.customersOnly", NOT_ENOUGH_CREDITS: "api.error.notEnoughCredits", HUMAN_CHECK_FAILED: "humancheck.failed" };
const STATUS: Record<number, string> = { 408: "timeout", 504: "timeout", 400: "invalid", 422: "invalid", 401: "auth", 403: "forbidden", 404: "notfound", 409: "conflict", 413: "toolarge", 429: "busy" };
/** The text for a failed call; null: our own cancellation, say nothing. The server's own words are never shown. */
export function errorKey(r: Reply | null, e?: Failure): string | null {
  if (e) return e.timedOut ? "api.error.timeout" : e.aborted ? null : e.networkError ? (e.offlineHint ? "api.error.offline" : "api.error.connection") : "api.error.generic";
  const code = r?.data?.message, s = r?.status ?? 0;
  if (typeof code === "string" && Object.hasOwn(CODES, code)) return CODES[code];
  return `api.error.${STATUS[s] ?? (s >= 500 && s <= 599 ? "unavailable" : "generic")}`;
}
