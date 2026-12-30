import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];
const assign = vi.fn();
const CREDITS = (over: Record<string, unknown> = {}) => ({ creditToman: 7000, confirmHours: 48, inProcess: [], available: 70, cashable: 10, held: 0, history: [{ at: "2026-12-16T08:00:00Z", change: 60, reason: "purchase", note: null }],
  payments: [{ id: "p1", credits: 60, amountToman: 420000, status: "paid", createdAt: "2026-12-16T08:00:00Z" }], cashouts: [], ...over });

beforeEach(() => {
  calls = [];
  routes = { "GET /api/customer/credits": () => [200, CREDITS()] };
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

describe("customer credits page", () => {
  it("shows available, cashable and held in Persian digits", async () => {
    show("/dashboard/my/credits");
    expect(await screen.findByText("۷۰")).toBeTruthy();
    expect(screen.getByText("۱۰")).toBeTruthy();
  });
  it("the history names the request of a line and calls a refund a refund", async () => {
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ history: [
      { at: "2026-12-18T08:00:00Z", change: 30, reason: "refund", note: null, requestCode: null }, { at: "2026-12-17T08:00:00Z", change: -30, reason: "job_hold", note: null, requestCode: "PC-1405-12" }] })];
    show("/dashboard/my/credits");
    expect((await screen.findByText("بازگشت اعتبار")).closest("li")!.textContent).toContain("+۳۰");
    expect(screen.getByText("PC-1405-12").closest("li")!.textContent).toContain("نگه‌داشته برای کار · PC-1405-12");
  });
  it("says beside the pay buttons what comes back and what can be withdrawn", async () => {
    show("/dashboard/my/credits");
    const p = await screen.findByText(/اگر کاری انجام نشود/);
    expect(p.textContent).toBe("اگر کاری انجام نشود یا اعتراضت پذیرفته شود، اعتبارش برمی‌گردد. اعتبار خریداری‌شده و اعتبار طرح را نمی‌توانی از داشبورد برداشت کنی؛ فقط اعتبار پولی‌ای که بعد از پذیرش اعتراض یا با تصمیم پشتیبانی برگشته قابل برداشت است. برای انصراف از خرید با ۰۲۱-۸۸۹۷۲۲۱۱ تماس بگیر. شرایط استفاده");
    expect(p.closest("section")!.querySelector(".credit-packs")).toBeTruthy();
    expect(screen.getByRole("link", { name: "۰۲۱-۸۸۹۷۲۲۱۱" }).getAttribute("href")).toBe("tel:+982188972211");
    expect(screen.getByText("اعتبار پولی‌ای را که بعد از پذیرش اعتراض یا با تصمیم پشتیبانی برگشته، می‌توانی به حساب بانکی به نام خودت برداشت کنی.")).toBeTruthy();
  });
  it("links to the terms on the public site", async () => {
    Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, protocol: "https:", hostname: "portal.example.test", port: "", assign } });
    show("/dashboard/my/credits");
    await screen.findByText(/اگر کاری انجام نشود/);
    expect(screen.getAllByRole("link", { name: "شرایط استفاده" }).map((l) => l.getAttribute("href"))).toEqual(["https://example.test/terms.html", "https://example.test/terms.html"]); // the pay box and the page foot
    expect(screen.getByRole("link", { name: "حریم خصوصی" }).getAttribute("href")).toBe("https://example.test/privacy.html");
  });
  it("pack cards show their Toman prices", async () => {
    show("/dashboard/my/credits");
    expect(await screen.findByText(/۴۲۰٬۰۰۰/)).toBeTruthy();
    expect(screen.getByText(/۱٬۹۹۵٬۰۰۰/)).toBeTruthy();
    expect(screen.getByText(/۵٬۶۷۰٬۰۰۰/)).toBeTruthy();
  });
  it("a custom 299 shows the no-discount price", async () => {
    show("/dashboard/my/credits");
    fireEvent.change(await screen.findByLabelText("مقدار دلخواه (۳۰ تا ۳٬۰۰۰ اعتبار)"), { target: { value: "299" } });
    expect(screen.getByText(/۲٬۰۹۳٬۰۰۰/)).toBeTruthy();
  });
  it("a custom amount typed with Persian digits counts", async () => {
    show("/dashboard/my/credits");
    const box = await screen.findByLabelText<HTMLInputElement>("مقدار دلخواه (۳۰ تا ۳٬۰۰۰ اعتبار)");
    fireEvent.change(box, { target: { value: "۲۹۹" } });
    expect(box.value).toBe("299");
    expect(screen.getByText(/۲٬۰۹۳٬۰۰۰/)).toBeTruthy();
  });
  it("paying posts the credits and goes to the gateway", async () => {
    routes["POST /api/customer/payments"] = () => [201, { paymentId: "p9", redirectUrl: "https://payment.example/StartPay/A1" }];
    show("/dashboard/my/credits");
    fireEvent.click((await screen.findAllByRole("button", { name: "پرداخت با زرین‌پال" }))[1]);
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://payment.example/StartPay/A1"));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ credits: 300, amountToman: 1_995_000 });
  });
  it("after the gateway: paid, failed and pending messages", async () => {
    show("/dashboard/my/credits?payment=p1");
    expect(await screen.findByText("پرداخت انجام شد و ۶۰ اعتبار به حسابت اضافه شد.")).toBeTruthy();
  });
  it("failed payment message", async () => {
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ payments: [{ id: "p2", credits: 60, amountToman: 420000, status: "failed", createdAt: "2026-12-16T08:00:00Z" }] })];
    show("/dashboard/my/credits?payment=p2");
    expect(await screen.findByText("پرداخت تأیید نشد. اگر پولی از حسابت کم شده، دوباره بررسی می‌شود و اعتبارش اضافه می‌شود؛ اگر تا فردا اضافه نشد، با پشتیبانی تماس بگیر.")).toBeTruthy();
  });
  it("pending payment message", async () => {
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ payments: [{ id: "p3", credits: 60, amountToman: 420000, status: "pending", createdAt: "2026-12-16T08:00:00Z" }] })];
    show("/dashboard/my/credits?payment=p3");
    expect(await screen.findByText("در حال بررسی پرداخت… چند دقیقهٔ دیگر دوباره سر بزن.")).toBeTruthy();
  });
  it("the cash-out form is hidden when nothing is cashable", async () => {
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ cashable: 0 })];
    show("/dashboard/my/credits");
    await screen.findByText("۷۰");
    expect(screen.queryByRole("heading", { name: "برداشت اعتبار بازگشتی" })).toBeNull();
  });
  it("a Sheba typed with Persian digits is sent with Latin digits", async () => {
    routes["POST /api/customer/cashouts"] = () => [201, { id: "co1" }];
    show("/dashboard/my/credits");
    fireEvent.change(await screen.findByLabelText("تعداد اعتبار"), { target: { value: "۵" } });
    fireEvent.change(screen.getByLabelText("شماره شبا"), { target: { value: "IR۸۲۰۵۴۰۱۰۲۶۸۰۰۲۰۸۱۷۹۰۹۰۰۲" } });
    fireEvent.change(screen.getByLabelText("نام صاحب حساب"), { target: { value: "سارا محمدی" } });
    fireEvent.click(screen.getByRole("button", { name: "درخواست برداشت" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ credits: 5, sheba: "IR820540102680020817909002", holderName: "سارا محمدی" }));
  });
  it("an old sign-in is signed out so the person signs in again", async () => {
    routes["POST /api/customer/cashouts"] = () => [403, { message: "FRESH_SIGN_IN_REQUIRED", statusCode: 403 }];
    show("/dashboard/my/credits");
    fireEvent.change(await screen.findByLabelText("تعداد اعتبار"), { target: { value: "5" } });
    fireEvent.change(await screen.findByLabelText("شماره شبا"), { target: { value: "IR820540102680020817909002" } });
    fireEvent.change(screen.getByLabelText("نام صاحب حساب"), { target: { value: "سارا محمدی" } });
    fireEvent.click(screen.getByRole("button", { name: "درخواست برداشت" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/auth/sign-out")).toBe(true));
  });
  it("an invalid Sheba shows its message", async () => {
    routes["POST /api/customer/cashouts"] = () => [400, { message: "INVALID_SHEBA", statusCode: 400 }];
    show("/dashboard/my/credits");
    fireEvent.change(await screen.findByLabelText("تعداد اعتبار"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("شماره شبا"), { target: { value: "IR000000000000000000000000" } });
    fireEvent.change(screen.getByLabelText("نام صاحب حساب"), { target: { value: "سارا محمدی" } });
    fireEvent.click(screen.getByRole("button", { name: "درخواست برداشت" }));
    expect(await screen.findByText("شمارهٔ شبا درست نیست؛ ۲۴ رقم بعد از IR را دوباره بررسی کن.")).toBeTruthy();
  });
  it("deleting the account with credit asks to forfeit it, then sends forfeit", async () => {
    routes["GET /api/customer/me"] = () => [200, { name: "سارا", phone: "09120000000", contactMethod: "phone", address: null, devices: [] }];
    routes["DELETE /api/customer/me"] = (b) => (b?.forfeit ? [204] : [409, { message: "CASHABLE_CREDIT", statusCode: 409 }]);
    show("/dashboard/my/info");
    fireEvent.click(await screen.findByRole("button", { name: "حذف حساب" }));
    fireEvent.click(await screen.findByRole("button", { name: "پاک کردن حساب" }));
    expect(await screen.findByText(/اعتبار قابل برداشت داری/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "پاک کن و اعتبار را از دست بده" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "DELETE").map((c) => c.body)).toEqual([undefined, { forfeit: true }]));
  });
});
