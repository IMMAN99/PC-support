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
  createdAt: "2026-12-17T07:00:00Z", events: [], money: { quotes, confirmHours: 48, disputeHours: 48 }, ...over });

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
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/accept"))?.body).toEqual({ pay: "direct" }));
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
    expect(screen.getByRole("link", { name: "خرید اعتبار" }).getAttribute("href")).toBe("/customer/credits");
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
    expect((await screen.findByRole("link", { name: "رزرو نوبت حضوری" })).getAttribute("href")).toBe("/customer/requests/new?type=onsite");
  });
  it("a direct-paid job marked not fixed can still be disputed", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "not_fixed", payMethod: "direct", listCredits: 90, offPercent: 0, credits: 90 })], { type: "onsite" })];
    show("/customer/requests/PC-1");
    expect(await screen.findByRole("button", { name: "اعتراض" })).toBeTruthy();
  });
  it("credits page shows credits held for jobs", async () => {
    routes["GET /api/customer/credits"] = () => [200, { available: 70, cashable: 0, held: 0, heldForJobs: 25, history: [{ at: "2026-12-17T08:00:00Z", change: -25, reason: "job_hold", note: null }], payments: [], cashouts: [] }];
    show("/customer/credits");
    expect(await screen.findByText("نگه‌داشته برای کارها")).toBeTruthy();
    expect(screen.getByText("۲۵")).toBeTruthy();
    expect(screen.getByText("نگه‌داشته برای کار")).toBeTruthy();
  });
});
