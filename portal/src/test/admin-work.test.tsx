import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FULL } from "./perms";
import { MemoryRouter } from "react-router";
import axe from "axe-core";
import { App } from "../App";
import { SessionProvider } from "../session";

const ME = { id: "a1", email: "admin@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true };
const QUEUE = { isSenior: true, mine: null, appointments: [],
  waiting: [{ id: "w1", code: "PC-WAIT01", type: "remote", category: "ویندوز", os: null, tool: null, description: "کند شده", createdAt: new Date().toISOString(), isSample: false, escalationNote: null }],
  escalated: [{ id: "e1", code: "PC-ESC001", type: "remote", category: "شبکه", os: null, tool: null, description: "وای‌فای", createdAt: new Date().toISOString(), isSample: false, escalationNote: "نیاز به ارشد" }] };
const DETAIL = (assigneeId: string) => ({ id: "r1", code: "PC-MINE01", type: "remote", status: "assigned", description: "x", isSample: false, createdAt: new Date().toISOString(),
  assignee: { id: assigneeId, name: "کسی" }, events: [], customerDevices: [] });

let calls: { url: string; init?: RequestInit }[] = [];
function serve(me: object, extra: Record<string, unknown> = {}) {
  calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.endsWith("/api/me")) return new Response(JSON.stringify(me), { status: 200 });
    if (u.endsWith("/api/me/permissions")) return new Response(JSON.stringify(FULL), { status: 200 });
    if (u.endsWith("/api/presence/me")) return new Response(JSON.stringify({ available: false, onLeaveUntil: null }), { status: 200 });
    if (u.endsWith("/api/presence/heartbeat")) return new Response(JSON.stringify({ available: true }), { status: 200 });
    if (u.endsWith("/api/queue")) return new Response(JSON.stringify(QUEUE), { status: 200 });
    if (u.endsWith("/api/queue/w1/claim")) return new Response("{}", { status: 200 });
    for (const [k, v] of Object.entries(extra)) if (u.includes(k)) return new Response(JSON.stringify(v), { status: 200 });
    return new Response("[]", { status: 200 });
  }) as unknown as typeof fetch;
}
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);

describe("admin availability switch", () => {
  it("sits in the top bar and sends a heartbeat when turned on", async () => {
    serve(ME);
    show("/dashboard/office");
    const sw = await screen.findByRole("switch", { name: "در دسترس هستم" });
    expect(sw.closest("header")).not.toBeNull();
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute("aria-checked", "true"));
    const hb = calls.find((c) => c.url.endsWith("/api/presence/heartbeat"))!;
    expect(hb.init!.body).toBe('{"available":true}');
  });
  it("the top-bar online count updates as soon as the switch turns on, without a reload", async () => {
    serve(ME);
    let online = 0;
    const base = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/api/presence")) return new Response(JSON.stringify({ online }), { status: 200 });
      if (String(url).endsWith("/api/presence/heartbeat")) online = 1;
      return base(url, init);
    }) as unknown as typeof fetch;
    show("/dashboard/office");
    await screen.findByText("۰ آنلاین");
    fireEvent.click(await screen.findByRole("switch", { name: "در دسترس هستم" }));
    expect(await screen.findByText("۱ آنلاین")).toBeInTheDocument();
  });
  it("is not shown before the second proof", async () => {
    serve({ ...ME, twoFactorEnabled: false, more: true, setup: true });
    show("/setup");
    await screen.findByRole("heading", { name: "یک راه دوم برای ورود بساز" });
    await act(async () => {});   // flush effects: the switch would have asked for presence by now
    expect(calls.some((c) => c.url.endsWith("/api/presence/me"))).toBe(false);
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("«کار فنی» page", () => {
  it("is in the admin menu", async () => {
    serve(ME);
    show("/dashboard/office");
    const side = within(await waitFor(() => { const n = document.querySelector(".pv-side nav"); if (!n) throw new Error("no menu"); return n as HTMLElement; }));
    expect(await side.findByText("کار فنی")).toHaveAttribute("href", "/dashboard/office/work");
  });
  it("shows the queue; take posts the claim; links open admin pages", async () => {
    serve(ME, { "/api/requests/w1": DETAIL("a1") });
    show("/dashboard/office/work");
    expect(await screen.findByText("PC-WAIT01")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /ارجاع‌شده‌ها/ }));
    expect(await screen.findByText("PC-ESC001")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: /صف/ }));
    fireEvent.click(await screen.findByRole("button", { name: "برداشتن" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/queue/w1/claim") && c.init?.method === "POST")).toBe(true));
    await waitFor(() => expect(document.title).toMatch(/^درخواست مشتری/));
  });
  it("has no serious or critical axe violation", async () => {
    serve(ME);
    show("/dashboard/office/work");
    await screen.findByText("PC-WAIT01");
    const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  });
});

describe("admin request page", () => {
  it("shows technician actions and release on the admin's own request", async () => {
    serve(ME, { "/api/requests/r1": DETAIL("a1") });
    show("/dashboard/office/requests/r1");
    expect(await screen.findByRole("button", { name: "شروع کار" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /آزاد کردن/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /بازگشت/ })).toHaveAttribute("href", "/dashboard/office/work");
  });
  it("keeps today's admin view on someone else's request", async () => {
    serve(ME, { "/api/requests/r1": DETAIL("t9") });
    show("/dashboard/office/requests/r1");
    await screen.findByText("PC-MINE01", { exact: false });
    expect(screen.queryByRole("button", { name: "شروع کار" })).toBeNull();
    expect(screen.queryByRole("button", { name: /آزاد کردن/ })).toBeNull();
    expect(screen.getByRole("link", { name: /بازگشت/ })).toHaveAttribute("href", "/dashboard/office/requests");
  });
});

describe("admin work queue 403", () => {
  it("shows an error, not the technician apply flow", async () => {
    serve(ME);
    const base = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    globalThis.fetch = vi.fn(async (u: string, i?: RequestInit) => String(u).endsWith("/api/queue") ? new Response(JSON.stringify({ error: "x" }), { status: 403 }) : base(u, i)) as unknown as typeof fetch;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { unmount } = show("/dashboard/office/work");
    try {
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 1, name: "کار فنی" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "درخواست همکاری" })).toBeNull();
      const queueCalls = () => (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls.filter(([u]) => String(u).endsWith("/api/queue")).length;
      const before = queueCalls();
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(queueCalls()).toBe(before);
    } finally { unmount(); vi.useRealTimers(); }
  });
});
