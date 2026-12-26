import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];

const QUOTE = (over: Record<string, unknown> = {}) => ({ id: "q1", kind: "job", status: "sent", listCredits: 30, offPercent: 50, credits: 15, reason: null,
  priceItemName: "نصب یا راه‌اندازی یک نرم‌افزار", payMethod: null, tomanValue: null, doneAt: null, chargedAt: null, refundedAt: null, createdAt: "2026-12-17T08:00:00Z", dispute: null, ...over });
const DETAIL = (quotes: unknown[], over: Record<string, unknown> = {}) => ({ code: "PC-1", type: "remote", status: "in_progress", category: "نرم‌افزار", description: "نصب",
  os: null, tool: null, contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: null, address: null, publicNote: null, appointment: null,
  createdAt: "2026-12-17T07:00:00Z", events: [], money: { quotes, confirmHours: 48, disputeHours: 48, creditToman: 7000 }, ...over });

beforeEach(() => {
  calls = [];
  routes = {};
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const u = String(url);
    calls.push({ method, url: u, body });
    if (u === "/api/me") return new Response(JSON.stringify(CUSTOMER), { status: 200 });
    const [status, out] = routes[`${method} ${u}`]?.(body) ?? [200, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);

describe("customer job money", () => {
  it("a sent quote shows price, discount and the never-pay line", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE()])];
    show("/customer/requests/PC-1");
    expect(await screen.findByText("نصب یا راه‌اندازی یک نرم‌افزار")).toBeTruthy();
    expect(screen.getByText(/۵۰٪ تخفیف اولین کار/)).toBeTruthy();
    expect(screen.getByText(/۱۵ اعتبار/)).toBeTruthy();
    expect(screen.getByText("هیچ‌وقت مستقیم به کارشناس پول نده؛ همهٔ پرداخت‌ها از طریق سایت است.")).toBeTruthy();
  });
  it("an on-site quote offers direct pay with its Toman amount", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ priceItemName: "نصب ویندوز و درایورها", listCredits: 90, offPercent: 0, credits: 90 })], { type: "onsite" })];
    routes["POST /api/customer/requests/PC-1/quotes/q1/accept"] = () => [200, { id: "q1", status: "accepted" }];
    show("/customer/requests/PC-1");
    expect(await screen.findByText(/۶۳۰٬۰۰۰ تومان/)).toBeTruthy();
    expect(screen.getByText("برای کار حضوری می‌توانی مستقیم به کارشناس پرداخت کنی؛ فقط همان مبلغی را بده که اینجا نوشته شده.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "پرداخت مستقیم به کارشناس" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/accept"))?.body).toEqual({ pay: "direct", amountToman: 630_000 }));
  });
  it("accept posts and shows held", async () => {
    let accepted = false;
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE(accepted ? { status: "accepted", payMethod: "credits" } : {})])];
    routes["POST /api/customer/requests/PC-1/quotes/q1/accept"] = () => { accepted = true; return [200, { id: "q1", status: "accepted" }]; };
    show("/customer/requests/PC-1");
    fireEvent.click(await screen.findByRole("button", { name: "قبول و نگه‌داشتن اعتبار" }));
    expect(await screen.findByText(/اعتبار نگه داشته شد/)).toBeTruthy();
    expect(calls.find((c) => c.url.endsWith("/accept"))?.body).toEqual({ pay: "credits" });
  });
  it("not enough credit links to buying", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE()])];
    routes["POST /api/customer/requests/PC-1/quotes/q1/accept"] = () => [409, { message: "NOT_ENOUGH_CREDITS" }];
    show("/customer/requests/PC-1");
    fireEvent.click(await screen.findByRole("button", { name: "قبول و نگه‌داشتن اعتبار" }));
    expect(await screen.findByText("اعتبارت کافی نیست. اول از «اعتبار من» اعتبار بخر.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "خرید اعتبار" }).getAttribute("href")).toBe("/customer/credits?need=1");
  });
  it("done shows confirm and dispute; dispute sends the reason", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "done", payMethod: "credits", doneAt: new Date().toISOString() })], { status: "resolved" })];
    routes["POST /api/customer/requests/PC-1/quotes/q1/dispute"] = () => [201, { id: "d1", status: "open" }];
    show("/customer/requests/PC-1");
    expect(await screen.findByRole("button", { name: "تأیید" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "اعتراض" }));
    fireEvent.change(screen.getByLabelText("دلیل اعتراض"), { target: { value: "مشکل هنوز هست" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت اعتراض" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/dispute"))?.body).toEqual({ reason: "مشکل هنوز هست" }));
  });
  it("not fixed offers an in-person booking", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "not_fixed" })])];
    show("/customer/requests/PC-1");
    expect((await screen.findByRole("link", { name: "رزرو نوبت حضوری" })).getAttribute("href")).toBe("/customer/new?type=onsite");
  });
  it("a direct-paid job marked not fixed can still be disputed", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "not_fixed", payMethod: "direct", listCredits: 90, offPercent: 0, credits: 90 })], { type: "onsite" })];
    show("/customer/requests/PC-1");
    expect(await screen.findByRole("button", { name: "اعتراض" })).toBeTruthy();
  });
  it("credits page shows credits held for jobs", async () => {
    routes["GET /api/customer/credits"] = () => [200, { creditToman: 7000, confirmHours: 48, inProcess: [], available: 70, cashable: 0, held: 0, heldForJobs: 25, history: [{ at: "2026-12-17T08:00:00Z", change: -25, reason: "job_hold", note: null }], payments: [], cashouts: [] }];
    show("/customer/credits");
    expect(await screen.findByText("در جریان")).toBeTruthy();
    expect(screen.getByText("۲۵")).toBeTruthy();
    expect(screen.getByText("نگه‌داشته برای کار")).toBeTruthy();
  });
});

describe("credits in process and a changed price", () => {
  const CREDITS = (over: Record<string, unknown> = {}) => ({ available: 80, cashable: 0, held: 0, heldForJobs: 0, creditToman: 8000, confirmHours: 48, inProcess: [], history: [], payments: [], cashouts: [], ...over });
  const ROW = (over: Record<string, unknown>) => ({ code: "PC-7K2MQA", kind: "job", title: "نصب آفیس", credits: 30, status: "accepted", doneAt: null, disputed: false, ...over });
  it("each line says what it waits for and opens its request", async () => {
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ heldForJobs: 175, inProcess: [ROW({ status: "done", doneAt: new Date(Date.now() - 7 * 3_600_000 + 60_000).toISOString() }), ROW({ code: "PC-2", title: "شبکه", credits: 40 }),
      ROW({ code: "PC-3", title: "فایل", credits: 25, status: "done", doneAt: new Date().toISOString(), disputed: true }), ROW({ code: "PC-9XW3TR", kind: "visit_fee", title: null, credits: 50 }), ROW({ code: "PC-5", kind: "urgent_fee", title: null })] })];
    show("/customer/credits");
    expect(await screen.findByRole("heading", { name: "در جریان" })).toBeTruthy();
    const rows = [...document.querySelectorAll<HTMLAnchorElement>(".process-row")];
    expect(rows.map((r) => r.getAttribute("href"))).toEqual(["PC-7K2MQA", "PC-2", "PC-3", "PC-9XW3TR", "PC-5"].map((x) => `/customer/requests/${x}`));
    const says = ["نصب آفیس · PC-7K2MQA۳۰ اعتبارتمام شد؛ منتظر تأیید تو (۴۲ ساعت مانده)", "شبکه · PC-2۴۰ اعتبارکار در حال انجام است", "فایل · PC-3۲۵ اعتباراعتراض در حال بررسی است",
      "هزینهٔ آمدن کارشناس · PC-9XW3TR۵۰ اعتبارنگه داشته شده تا آمدن کارشناس", "هزینهٔ فوری · PC-5۳۰ اعتبارنگه داشته شده تا قبول کارشناس"];
    expect(rows.map((r) => r.textContent)).toEqual(says);
  });
  it("nothing in process: no section", async () => {
    routes["GET /api/customer/credits"] = () => [200, CREDITS()];
    show("/customer/credits");
    await screen.findByText(/هر اعتبار ۸٬۰۰۰ تومان/);
    expect(screen.queryByText("در جریان")).toBeNull();
  });
  it("the price changed while the page was open: the new amount shows, and only the second press sends it", async () => {
    let toman = 7000;
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ creditToman: toman })];
    routes["POST /api/customer/payments"] = () => { toman = 8000; return [409, { message: "PRICE_CHANGED:480000" }]; };
    show("/customer/credits");
    expect(await screen.findByText("۴۲۰٬۰۰۰ تومان")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "پرداخت با زرین‌پال" })[0]);
    expect((await screen.findByRole("alert")).textContent).toContain("۴۸۰٬۰۰۰ تومان");
    expect(await screen.findByText("۴۸۰٬۰۰۰ تومان")).toBeTruthy();
    const sent = () => calls.filter((c) => c.url === "/api/customer/payments").map((c) => c.body);
    expect(sent()).toEqual([{ credits: 60, amountToman: 420_000 }]);
    fireEvent.click(screen.getAllByRole("button", { name: "پرداخت با زرین‌پال" })[0]);
    await waitFor(() => expect(sent()[1]).toEqual({ credits: 60, amountToman: 480_000 }));
  });
  it("paying the technician by hand sends the amount on the page", async () => {
    let toman = 7000;
    routes["GET /api/customer/requests/PC-1"] = () => { const d = DETAIL([QUOTE({ offPercent: 0, credits: 30 })], { type: "onsite" }); return [200, { ...d, money: { ...d.money, creditToman: toman } }]; };
    routes["POST /api/customer/requests/PC-1/quotes/q1/accept"] = () => { toman = 8000; return [409, { message: "PRICE_CHANGED:240000" }]; };
    show("/customer/requests/PC-1");
    expect(await screen.findByText("۳۰ اعتبار (۲۱۰٬۰۰۰ تومان)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "پرداخت مستقیم به کارشناس" }));
    expect(await screen.findByText("۳۰ اعتبار (۲۴۰٬۰۰۰ تومان)")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ pay: "direct", amountToman: 210_000 });
  });
});
