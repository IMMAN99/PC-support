import { puzzleResponse } from "./hcPuzzle";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";
import { WALLET_REASON } from "../pages/TechnicianWallet";
import { CHARGED_BY } from "../pages/AdminMoney";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
const TECH = { id: "t1", email: "tech@example.test", name: "کارشناس", role: "technician", isSenior: false, twoFactorEnabled: false, applicationStatus: "approved" };
const ADMIN = { id: "a1", email: "a@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: object;
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];
const PRESENCE = { online: 1, freeNow: 1, urgentFeeCredits: 30, urgentMinutes: 15, visitFeeCredits: 50, creditToman: 7000 };
const PROFILE = { name: "سارا", phone: "09120000000", contactMethod: "phone", address: null, devices: [] };

beforeEach(() => {
  me = CUSTOMER; calls = [];
  routes = {
    "GET /api/presence": () => [200, PRESENCE],
    "GET /api/customer/me": () => [200, PROFILE],
    "GET /api/customer/plan": () => [200, { active: null, paidAhead: [], plans: {} }],
    "GET /api/me/permissions": () => [200, { admin: true, jobs: [], actions: ["requests.view_all", "requests.cancel", "requests.assign"] }],
    "GET /api/admin/technicians": () => [200, []],
  };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/human-check") return puzzleResponse();
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [404, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (p: string) => render(<SessionProvider><MemoryRouter initialEntries={[p]}><App /></MemoryRouter></SessionProvider>);
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);
const SWITCH = /درخواست فوری/;
const fee = (over: Record<string, unknown> = {}) => ({ id: "f1", kind: "urgent_fee", status: "accepted", listCredits: 30, offPercent: 0, credits: 30, reason: null, quantity: 1, priceItemId: null, byCustomer: false, toldAt: null, priceItemName: null,
  payMethod: "credits", tomanValue: 210000, doneAt: null, chargedAt: null, refundedAt: null, createdAt: "2026-12-22T08:00:00Z", dispute: null, ...over });
const detail = (over: Record<string, unknown>, quotes: object[]) => ({ code: "PC-AAA111", type: "remote", status: "new", urgent: true, urgentUntil: null, priority: true, category: "شبکه", description: "x",
  os: null, tool: null, contactMethod: "phone", preferredDate: null, preferredSlot: null, visitChoice: null, address: null, publicNote: null, appointment: null, createdAt: "2026-12-22T08:00:00Z",
  events: [], money: { quotes, confirmHours: 48, disputeHours: 48, creditToman: 7000, welcome: { percent: 0, left: 0 } }, ...over });
const MISSED = "کارشناس در زمان قول‌داده‌شده جواب نداد؛ هزینهٔ فوری برگشت.";

describe("urgent requests: the form", () => {
  it("offers the switch with fee and minutes, for remote only", async () => {
    show("/dashboard/my/new");
    expect((await screen.findByRole("checkbox", { name: SWITCH })).closest("label")!.textContent)
      .toBe("درخواست فوری — ۳۰ اعتبار، کارشناس تا ۱۵ دقیقه جواب می‌دهد؛ اگر نه، اعتبار برمی‌گردد.");
    fireEvent.click(screen.getByRole("radio", { name: "حضوری" }));
    expect(screen.queryByRole("checkbox", { name: SWITCH })).toBeNull();
  });
  it.each([["nobody is free", { ...PRESENCE, freeNow: 0 }], ["the option is off", { ...PRESENCE, urgentFeeCredits: 0 }]])("hides the switch when %s", async (_n, p) => {
    routes["GET /api/presence"] = () => [200, p];
    show("/dashboard/my/new");
    await screen.findByRole("heading", { name: "درخواست جدید" });
    await waitFor(() => expect(sent("GET", "/api/presence").length).toBe(2)); // the header pill asks too
    expect(screen.queryByRole("checkbox", { name: SWITCH })).toBeNull();
  });
  it("a subscriber with priority left sees it free", async () => {
    routes["GET /api/customer/plan"] = () => [200, { active: { priorityUsed: 1, priorityLimit: 4 }, paidAhead: [], plans: {} }];
    show("/dashboard/my/new");
    expect(await screen.findByText("درخواست فوری — رایگان با اشتراک")).toBeTruthy();
  });
  it("sends urgent; with too little credit offers buying or sending without it, keeping the form", async () => {
    routes["POST /api/requests"] = (b) => b?.urgent ? [409, { message: "NOT_ENOUGH_CREDITS" }] : [201, { code: "PC-AAA111" }];
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail({ urgent: false, priority: false }, [])];
    let have = 40;
    routes["GET /api/customer/credit-check"] = () => [200, { available: have, freeUrgent: false, paying: false }];
    show("/dashboard/my/new");
    fireEvent.click(await screen.findByRole("checkbox", { name: SWITCH }));
    fireEvent.change(screen.getByLabelText("مشکلت را کوتاه بنویس"), { target: { value: "وای‌فای قطع است" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /اجازه می‌دهم/ }));
    await screen.findByText(/کافی است/);
    have = 10;   // spent meanwhile: the server refuses
    fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" }));
    expect(await screen.findByText("۳۰ اعتبار لازم است. تو ۱۰ داری و ۲۰ کم داری.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "خرید اعتبار" }).getAttribute("href")).toBe("/dashboard/my/credits?need=20");
    fireEvent.click(screen.getByRole("button", { name: "بدون فوری ادامه می‌دهم" }));
    fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" }));
    await waitFor(() => expect(sent("POST", "/api/requests").length).toBe(2));
    const [a, b] = sent("POST", "/api/requests").map((c) => c.body!);
    expect([a.urgent, b.urgent, b.description]).toEqual([true, undefined, "وای‌فای قطع است"]);
  });
});

describe("a home visit: the fee is shown before sending", () => {
  const visitForm = async () => {
    show("/dashboard/my/new?type=onsite");
    fireEvent.click(await screen.findByRole("radio", { name: "کارشناس پیش من بیاید" }));
  };
  it("shows the fee, its rules and the buy link for a visit only", async () => {
    routes["GET /api/customer/credit-check"] = () => [200, { available: 0, freeUrgent: false, paying: false }];
    show("/dashboard/my/new?type=onsite");
    await screen.findByRole("heading", { name: "درخواست جدید" });
    await waitFor(() => expect(sent("GET", "/api/presence").length).toBe(2));
    expect(screen.queryByText(/هزینهٔ آمدن کارشناس/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "کارشناس پیش من بیاید" }));
    expect((await screen.findByText(/هزینهٔ آمدن کارشناس/)).textContent).toBe("هزینهٔ آمدن کارشناس ۵۰ اعتبار (۳۵۰٬۰۰۰ تومان) است. با ثبت درخواست، این اعتبار نگه داشته می‌شود و وقتی کارشناس رسید برداشته می‌شود. اگر پیش از آن درخواست لغو شود، برمی‌گردد؛ اگر در زمان ویزیت نباشی، برنمی‌گردد. هزینهٔ خود کار جداست.");
    expect((await screen.findByRole("link", { name: "خرید اعتبار" })).getAttribute("href")).toBe("/dashboard/my/credits?need=50");
  });
  it("follows the server's setting", async () => {
    routes["GET /api/presence"] = () => [200, { ...PRESENCE, visitFeeCredits: 40 }];
    await visitForm();
    expect(await screen.findByText(/۴۰ اعتبار \(۲۸۰٬۰۰۰ تومان\)/)).toBeTruthy();
  });
  it("a free visit has no notice", async () => {
    routes["GET /api/presence"] = () => [200, { ...PRESENCE, visitFeeCredits: 0 }];
    await visitForm();
    await waitFor(() => expect(sent("GET", "/api/presence").length).toBe(2));
    expect(screen.queryByText(/هزینهٔ آمدن کارشناس/)).toBeNull();
  });
});

describe("urgent requests: the customer's page", () => {
  const page = (over: Record<string, unknown>, quotes: object[]) => { routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail(over, quotes)]; show("/dashboard/my/requests/PC-AAA111"); };
  it("waiting: shows until when", async () => {
    page({ urgentUntil: new Date(Date.now() + 9 * 60_000).toISOString() }, [fee()]);
    expect(await screen.findByText(/فوری — تا ساعت .* پاسخ می‌گیری/)).toBeTruthy();
    expect(screen.getByText("هزینهٔ فوری: ۳۰ اعتبار (نگه داشته شده)")).toBeTruthy();
  });
  it("missed: says the fee came back", async () => {
    page({}, [fee({ status: "cancelled" })]);
    expect(await screen.findByText(MISSED)).toBeTruthy();
    expect(screen.getByText("هزینهٔ فوری: ۳۰ اعتبار (برگشت داده شد)")).toBeTruthy();
    expect(screen.queryByText(/پاسخ می‌گیری/)).toBeNull();
  });
  it("the deadline passed a moment ago and the sweep hasn't run: no stale promise", async () => {
    page({ urgentUntil: new Date(Date.now() - 20_000).toISOString() }, [fee()]);
    await screen.findByText(/هزینهٔ فوری: /);
    expect(screen.queryByText(/پاسخ می‌گیری/)).toBeNull();
    expect(screen.getByText("کارشناس در زمان قول‌داده‌شده جواب نداد؛ هزینهٔ فوری در حال برگشت است.")).toBeTruthy(); // still held until the sweep
    expect(screen.queryByText(MISSED)).toBeNull();
  });
  it("left open while waiting, it follows the answer by itself and goes on while the request is open; a failed refresh keeps the page", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      page({ urgentUntil: new Date(Date.now() + 9 * 60_000).toISOString() }, [fee()]);
      await screen.findByText(/پاسخ می‌گیری/);
      routes["GET /api/customer/requests/PC-AAA111"] = () => [503, {}];
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(screen.getByText(/پاسخ می‌گیری/)).toBeTruthy();
      routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail({ status: "assigned" }, [fee({ status: "charged" })])];
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(await screen.findByText("هزینهٔ فوری: ۳۰ اعتبار (پرداخت شد)")).toBeTruthy();
      const asked = sent("GET", "/api/customer/requests/PC-AAA111").length;
      expect(asked).toBe(3);
      routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail({ status: "resolved" }, [])];
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(sent("GET", "/api/customer/requests/PC-AAA111").length).toBe(asked + 1);   // closed: nothing more comes
    } finally { vi.useRealTimers(); }
  });
  it("answered: paid, and no way to object; cancelled by the customer: no «missed» line", async () => {
    page({ status: "assigned" }, [fee({ status: "charged", chargedAt: new Date().toISOString() })]);
    expect(await screen.findByText("هزینهٔ فوری: ۳۰ اعتبار (پرداخت شد)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "اعتراض" })).toBeNull();
  });
  it("cancelled by the customer: no «missed» line; refunded reads as given back", async () => {
    page({ status: "cancelled" }, [fee({ status: "cancelled" })]);
    await screen.findByText(/هزینهٔ فوری: /);
    expect(screen.queryByText(MISSED)).toBeNull();
  });
  it("a refunded fee reads as given back", async () => {
    page({ status: "cancelled" }, [fee({ status: "charged", refundedAt: "2026-12-22T09:00:00Z" })]);
    expect(await screen.findByText("هزینهٔ فوری: ۳۰ اعتبار (برگشت داده شد)")).toBeTruthy();
  });
});

describe("urgent requests: staff", () => {
  it("a taken-back share doesn't claim an accepted objection; the finance list names an urgent charge in Persian", () => {
    expect([WALLET_REASON.earning_reversal, CHARGED_BY.urgent]).toEqual(["برگشت سهم", "پاسخ فوری"]);
  });
  const ROW = (over: Record<string, unknown>) => ({ id: "r1", code: "PC-1", type: "remote", category: "نرم‌افزار", os: null, tool: null, description: "x", createdAt: new Date().toISOString(),
    isSample: false, escalationNote: null, priority: true, urgent: false, urgentUntil: null, ...over });
  const STAFF = (over: Record<string, unknown>, quotes: object[]) => ({ id: "r1", code: "PC-1", type: "remote", status: "assigned", urgent: true, urgentUntil: null, category: "نرم‌افزار", os: null, tool: null, description: "نصب",
    customerName: "علی", hasPhone: true, contactMethod: "phone", preferredDate: null, preferredSlot: null, visitChoice: null, address: null, escalationNote: null, appointmentKind: null, appointmentAt: null,
    appointmentNote: null, publicNote: null, closingNote: null, waitingSince: null, isSample: false, createdAt: "2026-12-22T07:00:00Z", assignee: { id: "t1", name: "کارشناس" }, events: [], money: { freeCheck: null, quotes }, ...over });
  it("queue: «فوری» with minutes left; after a miss only «فوری»; a plain priority request stays «اولویت»", async () => {
    me = TECH;
    routes["GET /api/queue"] = () => [200, { isSenior: false, escalated: [], mine: null, appointments: [], waiting: [
      ROW({ urgent: true, urgentUntil: new Date(Date.now() + 9.5 * 60_000).toISOString() }), ROW({ id: "r2", code: "PC-2", urgent: true }), ROW({ id: "r3", code: "PC-3" })] }];
    show("/dashboard/tech");
    expect(await screen.findByText("فوری · ۱۰ دقیقه مانده")).toBeTruthy();
    expect([screen.getAllByText("فوری").length, screen.getAllByText("اولویت").length]).toEqual([1, 1]);
  });
  it("giving back a request with a paid urgent fee says the share goes too, and waits for a yes", async () => {
    me = TECH;
    routes["GET /api/requests/r1"] = () => [200, STAFF({ status: "waiting_customer" }, [fee({ status: "charged" })])];
    routes["POST /api/requests/r1/release"] = () => [200, {}];
    routes["GET /api/queue"] = () => [200, { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [] }];
    show("/dashboard/tech/requests/r1");
    fireEvent.click(await screen.findByRole("button", { name: /آزاد کردن/ }));
    expect(await screen.findByText(/سهم تو از هزینهٔ فوری پس گرفته می‌شود/)).toBeTruthy();
    expect(sent("POST", "/api/requests/r1/release").length).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "برگشت به صف" }));
    await waitFor(() => expect(sent("POST", "/api/requests/r1/release").length).toBe(1));
  });
  it("admin cancel: ticking «به درخواست مشتری» sends byCustomer; unticked sends nothing", async () => {
    me = ADMIN;
    routes["GET /api/requests/r1"] = () => [200, STAFF({}, [fee({ status: "charged" })])];
    routes["POST /api/admin/requests/r1/cancel"] = () => [200, { id: "r1", status: "cancelled" }];
    show("/dashboard/office/requests/r1");
    fireEvent.click(await screen.findByRole("button", { name: "لغو" }));
    const box = screen.getByRole("checkbox", { name: "به درخواست مشتری (هزینهٔ فوری برنمی‌گردد)" });
    fireEvent.change(screen.getByLabelText(/دلیل لغو/), { target: { value: "زنگ زد" } });
    fireEvent.click(screen.getByRole("button", { name: "لغو درخواست" }));
    await waitFor(() => expect(sent("POST", "/api/admin/requests/r1/cancel")[0]?.body).toEqual({ note: "زنگ زد" }));
    fireEvent.click(await screen.findByRole("button", { name: "لغو" }));
    expect((screen.getByRole("checkbox", { name: /به درخواست مشتری/ }) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: /به درخواست مشتری/ }));
    fireEvent.change(screen.getByLabelText(/دلیل لغو/), { target: { value: "زنگ زد" } });
    fireEvent.click(screen.getByRole("button", { name: "لغو درخواست" }));
    await waitFor(() => expect(sent("POST", "/api/admin/requests/r1/cancel")[1]?.body).toEqual({ note: "زنگ زد", byCustomer: true }));
    expect(box).toBeTruthy();
  });
  it("the tick box is only for a paid urgent fee; the money card names the fee", async () => {
    me = ADMIN;
    routes["GET /api/requests/r1"] = () => [200, STAFF({ status: "new", assignee: null }, [fee()])];
    show("/dashboard/office/requests/r1");
    expect(await screen.findByText(/هزینهٔ فوری: ۳۰ اعتبار/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "لغو" }));
    expect(screen.queryByRole("checkbox", { name: /به درخواست مشتری/ })).toBeNull();
  });
});
