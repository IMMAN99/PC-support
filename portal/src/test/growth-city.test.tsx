import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const ME = { id: "a1", email: "admin@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true };
const STATS = { period: "30d", from: "", to: "", total: 124, outcome: { resolved: 98, cancelled: 11, open: 15 }, byType: { remote: 90, onsite: 34 },
  unit: "day", series: [{ start: "2026-12-14", count: 3 }, { start: "2026-12-15", count: 5 }], topCategories: [{ topic: "ارتقای رم", count: 31 }] };
const EMPTY = { ...STATS, total: 0, outcome: { resolved: 0, cancelled: 0, open: 0 }, byType: { remote: 0, onsite: 0 }, series: [], topCategories: [] };
let calls: { url: string; method: string; body?: unknown }[] = [];
let routes: Record<string, (method: string, body: unknown) => [number, unknown]> = {};
function serve(perms: { roles: string[]; actions: string[] }, extra: typeof routes = {}) {
  calls = [];
  routes = extra;
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: u, method, body });
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    if (u.endsWith("/api/me")) return json(ME);
    if (u.endsWith("/api/me/permissions")) return json(perms);
    if (u.endsWith("/api/presence/me")) return json({ available: false, onLeaveUntil: null });
    for (const [k, f] of Object.entries(routes)) if (u.includes(k)) { const [s, v] = f(method, body); return json(v, s); }
    return json([]);
  }) as unknown as typeof fetch;
}
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const GROWTH = { roles: ["growth"], actions: ["stats.view"] };
const menuLinks = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "منو" }));
  return within(document.getElementById("adminMenu")!).getAllByRole("link").map((a) => a.textContent ?? "");
};

describe("growth: statistics page", () => {
  it("growth lands on statistics", async () => {
    serve(GROWTH, { "/api/admin/stats": () => [200, STATS] });
    show("/admin/start");
    expect(await screen.findByRole("heading", { name: "آمار درخواست‌ها" })).toBeTruthy();
  });
  it("growth menu has statistics and account only", async () => {
    serve(GROWTH, { "/api/admin/stats": () => [200, STATS] });
    show("/admin/stats");
    await screen.findByRole("heading", { name: "آمار درخواست‌ها" });
    await waitFor(async () => expect(document.getElementById("adminMenu")!.textContent).not.toContain("درخواست‌های مشتری"));
    const links = await menuLinks();
    expect(links.some((l) => l.startsWith("آمار درخواست‌ها"))).toBe(true);
    expect(links.some((l) => l.startsWith("اطلاعات من"))).toBe(true);
  });
  it("shows the numbers and six period tabs", async () => {
    serve(GROWTH, { "/api/admin/stats": () => [200, STATS] });
    show("/admin/stats");
    expect(await screen.findByText("۱۲۴")).toBeTruthy();
    const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(tabs).toEqual(["امروز", "هفته", "۳۰ روز", "۹۰ روز", "۶ ماه", "۱۲ ماه"]);
    fireEvent.click(screen.getByRole("tab", { name: "هفته" }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/api/admin/stats?period=1w"))).toBe(true));
    expect(screen.getByText("ارتقای رم")).toBeTruthy();
  });
  it("empty period message", async () => {
    serve(GROWTH, { "/api/admin/stats": () => [200, EMPTY] });
    show("/admin/stats");
    expect(await screen.findByText("در این بازه درخواستی ثبت نشده.")).toBeTruthy();
  });
  it("no being-prepared card for growth (billing: role-pages test)", async () => {
    serve(GROWTH);
    show("/admin");
    await screen.findByRole("heading", { name: "نمای کلی" });
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/me/permissions"))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("بخش‌های نقش تو در حال آماده‌سازی است.")).toBeNull();
  });
});
