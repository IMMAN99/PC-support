// A pretend server that answers as the backend does (backend/src/requests/public.controller.ts), and the usual lookups.
import { createHash } from "node:crypto";
import { waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";

export type Reply = [number, unknown] | (() => [number, unknown] | Promise<never>);
export interface Call { path: string; body?: Record<string, unknown>; human?: { number: number } }
let calls: Call[], routes: Record<string, Reply[]>;
export const user = { role: "customer", phoneNumber: "09121234567", name: "سارا محمدی" };
export const presence = { online: 2, freeNow: 1, urgentFeeCredits: 30, urgentMinutes: 15, visitFeeCredits: 50 };
/** One reply for every call, or a list used in turn (the last one repeats). */
export const serve = (o: Record<string, Reply | Reply[]>) => { for (const k in o) routes[k] = (Array.isArray((o[k] as unknown[])[0]) || typeof (o[k] as unknown[])[0] === "function" ? o[k] : [o[k]]) as Reply[]; };
export const sent = (path: string) => calls.filter((c) => c.path === path);
export function startServer() {
  localStorage.setItem("poshtiban_consent", JSON.stringify({ v: "2026-10-30", prefs: false })); calls = []; routes = {};
  const salt = "s1", challenge = createHash("sha256").update(salt + 3).digest("hex");
  serve({ "/api/presence": [200, presence], "/api/auth/get-session": [200, null], "/api/human-check": [200, { salt, challenge, maxNumber: 5 }],
    "/api/auth/phone-number/send-otp": [200, {}], "/api/auth/phone-number/verify": [200, { user: { name: "" } }], "/api/auth/sign-out": [200, {}], "/api/requests": [201, { code: "PC-ABC234" }] });
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit = {}) => {
    const h = new Headers(init.headers).get("x-human-check");
    calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined, human: h ? JSON.parse(atob(h)) : undefined });
    const list = routes[path] ?? [[404, {}]], next = list.length > 1 ? list.shift()! : list[0], r = typeof next === "function" ? await next() : next;
    return { ok: r[0] < 300, status: r[0], json: async () => r[1] };
  }));
}
export const top = () => waitFor(() => { const d = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1); if (!d) throw new Error("no window"); return d; });
export const field = (id: string) => document.getElementById(id) as HTMLInputElement;
export const ready = () => waitFor(() => expect(sent("/api/presence").length).toBeGreaterThan(0));
