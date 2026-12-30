import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];
const assign = vi.fn();
const PLANS = { home: { credits: 300, off: 5, devices: 2, priceToman: 1_995_000 }, office: { credits: 900, off: 10, devices: 10, priceToman: 5_670_000 } };
const CREDITS = { creditToman: 7000, confirmHours: 48, inProcess: [], available: 300, cashable: 0, held: 0, history: [{ at: "2026-12-18T08:00:00Z", change: 300, reason: "purchase", note: null, source: "plan" }], payments: [], cashouts: [] };
const ACTIVE = { plan: "home", startsAt: "2026-12-18T08:00:00Z", endsAt: "2027-01-17T08:00:00Z", devices: [], devicesChangeLeft: 1, priorityUsed: 1, priorityLimit: 4, planCreditsLeft: 270 };

beforeEach(() => {
  calls = [];
  routes = {
    "GET /api/customer/credits": () => [200, CREDITS],
    "GET /api/customer/plan": () => [200, { active: null, paidAhead: [], plans: PLANS }],
    "GET /api/customer/me": () => [200, { name: "سارا", phone: "09120000000", contactMethod: null, address: null, devices: [{ id: "d1", label: "لپ‌تاپ", os: null, tool: "anydesk", remoteId: "123 456 789" }, { id: "d2", label: "بی‌شناسه", os: null, tool: "anydesk", remoteId: null }, { id: "d3", label: "عجیب", os: null, tool: "anydesk", remoteId: "ab/12" }] }],
  };
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, assign } });
  assign.mockClear();
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const u = String(url);
    calls.push({ method, url: u, body });
    if (u === "/api/me") return new Response(JSON.stringify(CUSTOMER), { status: 200 });
    const [status, out] = routes[`${method} ${u}`]?.(body) ?? [200, []];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);

describe("customer plan card", () => {
  it("no plan shows both plans with their prices", async () => {
    show("/dashboard/my/credits");
    expect(await screen.findByText("۵٬۶۷۰٬۰۰۰ تومان در ماه")).toBeTruthy();
    expect(screen.getByText("۱٬۹۹۵٬۰۰۰ تومان در ماه")).toBeTruthy();
    for (const b of screen.getAllByRole("button", { name: "خرید طرح" })) expect(b).toHaveClass("btn-ghost");   // not the browser's grey
  });
  it("buy posts { plan: 'home' } and follows redirectUrl", async () => {
    routes["POST /api/customer/payments"] = () => [201, { paymentId: "p1", redirectUrl: "https://pay/1" }];
    show("/dashboard/my/credits");
    fireEvent.click((await screen.findAllByRole("button", { name: "خرید طرح" }))[0]);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://pay/1"));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ plan: "home", amountToman: 1_995_000 });
  });
  it("active Home shows credits left, priority and the upgrade button; history labels plan credit", async () => {
    routes["GET /api/customer/plan"] = () => [200, { active: ACTIVE, paidAhead: [], plans: PLANS }];
    show("/dashboard/my/credits");
    expect(await screen.findByText(/اعتبار طرح: ۲۷۰ · اولویت: ۱ از ۴/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "ارتقا به طرح دفتر" })).toBeTruthy();
    expect(screen.getByText("اعتبار طرح ماهانه")).toBeTruthy();
  });
  it("saving computers sends normalized IDs, and only devices with a remote ID are offered", async () => {
    routes["GET /api/customer/plan"] = () => [200, { active: ACTIVE, paidAhead: [], plans: PLANS }];
    routes["PUT /api/customer/plan/devices"] = () => [200, { devices: ["123456789"] }];
    show("/dashboard/my/credits");
    fireEvent.click(await screen.findByLabelText("لپ‌تاپ"));
    expect(screen.queryByLabelText("بی‌شناسه")).toBeNull();
    expect(screen.queryByLabelText("عجیب")).toBeNull(); // the server would refuse this ID
    fireEvent.click(screen.getByRole("button", { name: "ذخیره" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ devices: ["123456789"] }));
  });
  it("DEVICE_CHANGE_LIMIT shows its text", async () => {
    routes["GET /api/customer/plan"] = () => [200, { active: { ...ACTIVE, devices: ["123456789"] }, paidAhead: [], plans: PLANS }];
    routes["PUT /api/customer/plan/devices"] = () => [409, { statusCode: 409, message: "DEVICE_CHANGE_LIMIT" }];
    show("/dashboard/my/credits");
    fireEvent.click(await screen.findByLabelText("لپ‌تاپ"));
    fireEvent.click(screen.getByRole("button", { name: "ذخیره" }));
    expect(await screen.findByText("این ماه رایانه‌های طرح را یک بار عوض کرده‌ای.")).toBeTruthy();
  });
  it("upgrade is hidden when the next month is already paid", async () => {
    routes["GET /api/customer/plan"] = () => [200, { active: ACTIVE, paidAhead: [{ plan: "home", startsAt: "2027-01-17T08:00:00Z" }], plans: PLANS }];
    show("/dashboard/my/credits");
    expect(await screen.findByRole("button", { name: "تمدید" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ارتقا به طرح دفتر" })).toBeNull();
  });
  it("after paying for a plan the message names the plan", async () => {
    routes["GET /api/customer/credits"] = () => [200, { ...CREDITS, payments: [{ id: "p9", credits: 300, amountToman: 1_995_000, status: "paid", createdAt: "2026-12-18T08:00:00Z", plan: "home" }] }];
    show("/dashboard/my/credits?payment=p9");
    expect(await screen.findByText(/طرح خانگی فعال شد/)).toBeTruthy();
  });
  it("?plan=office highlights Office", async () => {
    show("/dashboard/my/credits?plan=office");
    const office = (await screen.findByText("طرح دفتر")).closest("li")!;
    expect(office.className).toMatch(/is-selected/);
  });
  it("priority badge on a request", async () => {
    routes["GET /api/customer/requests/R-1"] = () => [200, { code: "R-1", type: "remote", status: "new", priority: true, category: "x", description: "", os: null, tool: null,
      contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: null, address: null, events: [], notes: [], money: { quotes: [], disputeHours: 48, confirmHours: 48, creditToman: 7000, welcome: { percent: 0, left: 0 } } }];
    show("/dashboard/my/requests/R-1");
    expect(await screen.findByText("اولویت")).toBeTruthy();
  });
});
