import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
function Where() { const l = useLocation(); return <span data-testid="where">{l.pathname + l.search}</span>; }
import { App } from "../App";
import { SessionProvider, type Me } from "../session";

const TECH: Me = { id: "t1", email: "tech@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
  username: "sara_m", displayUsername: "Sara_M", phoneNumber: "09120000001", applicationStatus: "approved" };
const ADMIN: Me = { ...TECH, id: "a1", name: "مالی", role: "admin", twoFactorEnabled: true, applicationStatus: null };
let me: Me;
let perms: { roles: string[]; actions: string[] };
let routes: Record<string, () => [number, unknown]>;
let calls: string[];
beforeEach(() => {
  me = TECH; perms = { roles: [], actions: [] }; routes = {}; calls = [];
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url); calls.push(u);
    const json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s });
    if (u === "/api/me") return json(me);
    if (u === "/api/me/permissions") return json(perms);
    if (u === "/api/presence/me") return json({ available: false, onLeaveUntil: null });
    const hit = Object.entries(routes).find(([k]) => u.startsWith(k));
    return hit ? json(hit[1]()[1], hit[1]()[0]) : json([]);
  }) as unknown as typeof fetch;
});
const show = (p: string) => render(<SessionProvider><MemoryRouter initialEntries={[p]}><App /></MemoryRouter></SessionProvider>);
const ROW = (over: Record<string, unknown>) => ({ id: "r1", code: "PC-1", type: "remote", category: "نرم‌افزار", os: null, tool: null, description: "x", createdAt: "2026-12-18T08:00:00Z",
  isSample: false, escalationNote: null, priority: false, ...over });
const DETAIL = (money: unknown) => ({ id: "r1", code: "PC-1", type: "remote", status: "in_progress", category: "نرم‌افزار", os: null, tool: null, description: "نصب", customerName: "علی",
  customerPhone: "0912", contactMethod: "phone", preferredDate: null, preferredSlot: null, visitChoice: null, address: null, escalationNote: null, appointmentKind: null, appointmentAt: null,
  appointmentNote: null, publicNote: null, closingNote: null, waitingSince: null, isSample: false, createdAt: "2026-12-17T07:00:00Z", assignee: { id: "t1", name: "سارا محمدی" }, events: [], money });
const SUBS = [{ userId: "u1", name: "سارا", phone: "0912***4567", plan: "home", endsAt: "2027-01-17T08:00:00Z", paidAheadMonths: 1, priorityUsed: 2, priorityLimit: 4, deviceCount: 2 }];

describe("plans for staff", () => {
  it("queue shows a «اولویت» badge on priority requests", async () => {
    routes["/api/queue"] = () => [200, { isSenior: false, waiting: [ROW({ id: "r1", code: "PC-1", priority: true }), ROW({ id: "r2", code: "PC-2" })], escalated: [], mine: null, appointments: [] }];
    show("/technician");
    expect(await screen.findByText("اولویت")).toBeTruthy();
    expect(screen.getAllByText("اولویت")).toHaveLength(1);
  });
  it("a plan free check reads «بررسی رایگان (طرح)»", async () => {
    routes["/api/price-items"] = () => [200, []];
    routes["/api/requests/r1"] = () => [200, DETAIL({ freeCheck: { startedAt: new Date().toISOString(), minutes: 15, byPlan: true }, quotes: [] })];
    show("/technician/requests/r1");
    expect(await screen.findByText(/بررسی رایگان \(طرح\): ۱۵ دقیقه/)).toBeTruthy();
  });
  it("finance sees «اشتراک‌ها» with masked phones and the state filter", async () => {
    me = ADMIN; perms = { roles: ["finance_manager"], actions: ["subscriptions.view"] };
    routes["/api/admin/subscriptions"] = () => [200, SUBS];
    show("/admin/subscriptions");
    expect(await screen.findByText(/0912\*\*\*4567|۰۹۱۲\*\*\*۴۵۶۷/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("وضعیت"), { target: { value: "ending" } });
    await waitFor(() => expect(calls).toContain("/api/admin/subscriptions?state=ending"));
  });
  it("admin payments name a plan payment", async () => {
    me = ADMIN; perms = { roles: ["finance_manager"], actions: ["payments.view"] };
    routes["/api/admin/payments"] = () => [200, [{ id: "p1", credits: 900, amountToman: 5_670_000, status: "paid", createdAt: "2026-12-18T08:00:00Z", refId: "1", customerName: "سارا", customerPhone: "0912***4567", plan: "office" }]];
    show("/admin/payments");
    expect(await screen.findByText(/طرح اداری/)).toBeTruthy();
  });
  it("a signed-out visitor sent to sign-in keeps the address to come back to", async () => {
    globalThis.fetch = vi.fn(async (url: string) => new Response(String(url) === "/api/me" ? "null" : "[]", { status: String(url) === "/api/me" ? 401 : 200 })) as unknown as typeof fetch;
    render(<SessionProvider><MemoryRouter initialEntries={["/customer/credits?plan=home"]}><App /><Where /></MemoryRouter></SessionProvider>);
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/customer/signin?next=%2Fcustomer%2Fcredits%3Fplan%3Dhome"));
  });
  it("the menu shows «اشتراک‌ها» to support, not to a dispatcher", async () => {
    me = ADMIN; perms = { roles: ["support"], actions: ["subscriptions.view", "requests.view_all"] };
    const a = show("/admin");
    fireEvent.click(await screen.findByRole("button", { name: "منو" }));
    expect((await screen.findAllByRole("link", { name: "اشتراک‌ها" })).length).toBeGreaterThan(0);
    a.unmount();
    perms = { roles: ["dispatcher"], actions: ["requests.view_all", "requests.assign"] };
    show("/admin");
    fireEvent.click(await screen.findByRole("button", { name: "منو" }));
    await screen.findAllByRole("link");
    expect(screen.queryByRole("link", { name: "اشتراک‌ها" })).toBeNull();
  });
});

describe("afterSignIn", () => {
  const c = { id: "c1", email: "x@customer.invalid", name: "س", role: "customer", isSenior: false, twoFactorEnabled: false } as Me;
  it("goes back to a customer page, never elsewhere", async () => {
    const { afterSignIn } = await import("../pages/CustomerSignIn");
    expect(afterSignIn(c, "/customer/credits?plan=home")).toBe("/customer/credits?plan=home");
    for (const bad of ["//evil.example/x", "/admin", "https://evil.example", "/customer//x", "/customer/\\evil"]) expect(afterSignIn(c, bad)).toBe("/customer");
    expect(afterSignIn(c, null)).toBe("/customer");
  });
});
