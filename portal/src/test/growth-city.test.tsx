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
    // Glisse's SegmentedControl is a radio group; the reading order is in aria-posinset (assets/glisse-rtl.ts)
    const tabs = screen.getAllByRole("radio").sort((a, b) => Number(a.getAttribute("aria-posinset")) - Number(b.getAttribute("aria-posinset"))).map((t) => t.querySelector(".lg-tab-face")!.textContent);
    expect(tabs).toEqual(["امروز", "هفته", "۳۰ روز", "۹۰ روز", "۶ ماه", "۱۲ ماه"]);
    fireEvent.click(screen.getByRole("radio", { name: "هفته" }));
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

const LEAD = { roles: ["city_lead"], actions: ["onsite.view", "onsite.assign", "onsite.schedule"] };
const ROWS = [
  { id: "r1", code: "PC-1", status: "new", category: "ارتقای رم", description: "لپ‌تاپ کند است", customerName: "علی", address: "تهران، ونک",
    preferredDate: "1405/10/01", preferredSlot: "صبح", visitChoice: "visit", appointmentAt: null, appointmentKind: null, appointmentNote: null,
    isSample: false, assignee: null, createdAt: "2026-12-14T08:00:00Z" },
  { id: "r2", code: "PC-2", status: "appointment_scheduled", category: "ارتقای SSD", description: "هارد عوض شود", customerName: "سارا", address: null,
    preferredDate: null, preferredSlot: null, visitChoice: "office", appointmentAt: "2026-12-20T07:00:00Z", appointmentKind: "office", appointmentNote: "ساعت 10 در دفتر",
    isSample: true, assignee: { id: "t1", name: "رضا" }, createdAt: "2026-12-13T08:00:00Z" },
];
const TECHS = [{ id: "t1", name: "رضا", isSenior: false, busy: false, scheduled: 0, serviceArea: "شمال" }, { id: "t2", name: "مینا", isSenior: true, busy: false, scheduled: 2, serviceArea: "غرب" }];
const onsiteRoutes = (write: (method: string, body: unknown) => [number, unknown] = () => [200, { id: "x", status: "assigned" }]) => ({
  "/api/admin/onsite/technicians": () => [200, TECHS] as [number, unknown],
  "/api/admin/onsite/": write,
  "/api/admin/onsite": () => [200, ROWS] as [number, unknown],
});

describe("city lead: in-person visits page", () => {
  it("city lead lands on visits", async () => {
    serve(LEAD, onsiteRoutes());
    show("/admin/start");
    expect(await screen.findByRole("heading", { name: "ویزیت‌های حضوری" })).toBeTruthy();
  });
  it("splits rows, shows office and sample badges and the request text, never a phone", async () => {
    serve(LEAD, onsiteRoutes());
    show("/admin/onsite");
    const unassigned = (await screen.findByRole("heading", { name: "بدون کارشناس" })).closest("section")!;
    const planned = screen.getByRole("heading", { name: "برنامهٔ ویزیت‌ها" }).closest("section")!;
    expect(await within(unassigned).findByText("PC-1")).toBeTruthy();
    expect(within(planned).getByText("PC-2")).toBeTruthy();
    expect(within(planned).getByText("مراجعه به دفتر")).toBeTruthy();
    expect(within(planned).getByText("نمونهٔ آزمایشی")).toBeTruthy();
    expect(screen.getByText("لپ‌تاپ کند است")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/09\d{9}|تلفن|موبایل/);
  });
  it("assign, schedule and swap post to their endpoints", async () => {
    serve(LEAD, onsiteRoutes());
    show("/admin/onsite");
    fireEvent.click(await screen.findByRole("button", { name: "سپردن به کارشناس" }));
    fireEvent.change(await screen.findByLabelText("کارشناس"), { target: { value: "t2" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/admin/onsite/r1/assign", body: { technicianId: "t2" } }));
    calls = calls.filter((c) => c.method !== "POST");
    fireEvent.click(await screen.findByRole("button", { name: "تغییر وقت" }));
    fireEvent.change(screen.getByLabelText(/تاریخ ویزیت/), { target: { value: "1405/10/01" } });
    fireEvent.change(screen.getByLabelText(/ساعت ویزیت/), { target: { value: "10:30" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.url).toBe("/api/admin/onsite/r2/schedule"));
    expect((calls.find((c) => c.method === "POST")!.body as { at: string }).at).toMatch(/Z$/);
    calls = calls.filter((c) => c.method !== "POST");
    fireEvent.click(await screen.findByRole("button", { name: "تعویض کارشناس" }));
    fireEvent.change(await screen.findByLabelText("کارشناس"), { target: { value: "t2" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/admin/onsite/r2/swap", body: { technicianId: "t2" } }));
  });
  it("VISIT_CLASH shows its Persian text", async () => {
    serve(LEAD, onsiteRoutes(() => [409, { message: "VISIT_CLASH", statusCode: 409 }]));
    show("/admin/onsite");
    fireEvent.click(await screen.findByRole("button", { name: "تعویض کارشناس" }));
    fireEvent.change(await screen.findByLabelText("کارشناس"), { target: { value: "t2" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت" }));
    expect(await screen.findByText("این کارشناس در این ساعت ویزیت دیگری دارد؛ ساعت دیگری انتخاب کن.")).toBeTruthy();
  });
  it("shows no empty-list message while the list is still loading", async () => {
    serve(LEAD, { "/api/admin/onsite/technicians": () => [200, TECHS] });
    const pending = globalThis.fetch;
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => String(url).endsWith("/api/admin/onsite") ? new Promise<Response>(() => {}) : (pending as typeof fetch)(url, init)) as unknown as typeof fetch;
    show("/admin/onsite");
    expect(await screen.findByText("در حال بارگذاری…")).toBeTruthy();
    expect(screen.queryByText("ویزیتی در برنامه نیست.")).toBeNull();
    expect(screen.queryByText("همهٔ درخواست‌های حضوری کارشناس دارند.")).toBeNull();
  });
  it("a failed technician list is reported, not hidden", async () => {
    serve(LEAD, { "/api/admin/onsite/technicians": () => [500, { message: "BOOM" }], "/api/admin/onsite": () => [200, ROWS] });
    show("/admin/onsite");
    await screen.findByText("PC-1");
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
  it("row buttons name their request, the panel takes focus, the picker shows each diary", async () => {
    serve(LEAD, onsiteRoutes());
    show("/admin/onsite");
    const assign = await screen.findByRole("button", { name: "سپردن به کارشناس" });
    expect(assign).toHaveAccessibleDescription(/PC-1/);
    fireEvent.click(assign);
    const picker = await screen.findByLabelText("کارشناس");
    await waitFor(() => expect(document.activeElement).toBe(picker));
    expect(within(picker).getByRole("option", { name: /مینا/ }).textContent).toContain("۲ ویزیت");
  });
  it("customer and staff free text is isolated and shows Persian digits", async () => {
    serve(LEAD, onsiteRoutes());
    show("/admin/onsite");
    const date = await screen.findByText(/۱۴۰۵\/۱۰\/۰۱/);
    expect(date.closest(".user-text")).toBeTruthy();
    const note = screen.getByText("ساعت ۱۰ در دفتر");
    expect(note.closest(".user-text")).toBeTruthy();
  });
});

describe("statistics tabs: keyboard", () => {
  it("arrow keys move between periods (RTL: left is next) and only the selected tab is in the tab order", async () => {
    serve(GROWTH, { "/api/admin/stats": () => [200, STATS] });
    show("/admin/stats");
    const first = await screen.findByRole("radio", { name: "۳۰ روز" });
    expect(screen.getAllByRole("radio").filter((t) => t.tabIndex === 0)).toEqual([first]);
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    const next = screen.getByRole("radio", { name: "۹۰ روز" });
    await waitFor(() => expect(next).toHaveAttribute("aria-checked", "true"));
    expect(document.activeElement).toBe(next);
    fireEvent.keyDown(next, { key: "ArrowRight" });
    await waitFor(() => expect(first).toHaveAttribute("aria-checked", "true"));
    fireEvent.keyDown(first, { key: "ArrowDown" });   // down is next, up is previous, also in the reversed row
    await waitFor(() => expect(next).toHaveAttribute("aria-checked", "true"));
    fireEvent.keyDown(next, { key: "ArrowUp" });
    await waitFor(() => expect(first).toHaveAttribute("aria-checked", "true"));
    fireEvent.keyDown(first, { key: "End" });
    await waitFor(() => expect(screen.getByRole("radio", { name: "۱۲ ماه" })).toHaveAttribute("aria-checked", "true"));
  });
});
