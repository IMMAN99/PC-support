import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FULL } from "./perms";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider, type Me } from "../session";

const TECH: Me = { id: "t1", email: "tech@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
  username: "sara_m", displayUsername: "Sara_M", phoneNumber: "09120000001", applicationStatus: "approved" };
const ADMIN: Me = { ...TECH, id: "a1", name: "مدیر", role: "admin", twoFactorEnabled: true, applicationStatus: null };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: Me;
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];

const PRICES = [{ id: "p1", name: "نصب یا راه‌اندازی یک نرم‌افزار", group: "software", place: "any", credits: 30 },
  { id: "p4", name: "نصب ویندوز و درایورها", group: "windows", place: "in_person", credits: 90 }, { id: "p9", name: "تعمیر مادربرد", group: "hardware", place: "office", credits: null }];
const QUOTE = (over: Record<string, unknown> = {}) => ({ id: "q1", kind: "job", status: "accepted", listCredits: 30, offPercent: 0, credits: 30, reason: null, quantity: 1, priceItemId: "p1", byCustomer: false, toldAt: null,
  priceItemName: "نصب یا راه‌اندازی یک نرم‌افزار", payMethod: "credits", tomanValue: 210000, doneAt: null, chargedAt: null, refundedAt: null, createdAt: "2026-12-17T08:00:00Z", dispute: null, ...over });
const DETAIL = (money: unknown, over: Record<string, unknown> = {}) => ({ id: "r1", code: "PC-1", type: "remote", status: "in_progress", category: "نرم‌افزار", os: null, tool: null,
  description: "نصب", customerName: "علی", hasPhone: true, contactMethod: "phone", preferredDate: null, preferredSlot: null, visitChoice: null, address: null,
  escalationNote: null, appointmentKind: null, appointmentAt: null, appointmentNote: null, publicNote: null, closingNote: null, waitingSince: null, isSample: false,
  createdAt: "2026-12-17T07:00:00Z", assignee: { id: "t1", name: "سارا محمدی" }, events: [], money, ...over });

beforeEach(() => {
  me = TECH; routes = { "GET /api/me/permissions": () => [200, FULL], "GET /api/price-items": () => [200, PRICES] }; calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [200, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const body = (url: string) => calls.find((c) => c.method === "POST" && c.url === url)?.body;

describe("technician job money", () => {
  it("free check posts the device id and shows the timer", async () => {
    let started = false;
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: started ? { startedAt: new Date().toISOString(), minutes: 15 } : null, quotes: [] })];
    routes["POST /api/requests/r1/free-check"] = () => { started = true; return [201, {}]; };
    show("/dashboard/tech/requests/r1");
    fireEvent.change(await screen.findByLabelText("شناسهٔ دستگاه در برنامهٔ اتصال"), { target: { value: "123 456 789" } });
    fireEvent.click(screen.getByRole("button", { name: "شروع بررسی رایگان" }));
    expect(await screen.findByText(/بررسی رایگان: ۱۵ دقیقه/)).toBeTruthy();
    expect(body("/api/requests/r1/free-check")).toEqual({ deviceId: "123 456 789" });
  });
  it("quote from the list posts priceItemId", async () => {
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [] })];
    routes["POST /api/requests/r1/quote"] = () => [201, {}];
    show("/dashboard/tech/requests/r1");
    await screen.findByRole("option", { name: /نصب یا راه‌اندازی یک نرم‌افزار/ });   // the price list loads after the page
    fireEvent.change(screen.getByLabelText("کار", { selector: "select" }), { target: { value: "p1" } });
    fireEvent.click(screen.getByRole("button", { name: "فرستادن قیمت" }));
    await waitFor(() => expect(body("/api/requests/r1/quote")).toEqual({ priceItemId: "p1" }));
    expect(screen.queryByRole("option", { name: /نصب ویندوز/ })).toBeNull();   // only remote items on a remote request
  });
  it("an in-person request lists what fits it, by group; the office's own services only for the office", async () => {
    const at = (over: Record<string, unknown>) => { routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [] }, { type: "onsite", ...over })]; return show("/dashboard/tech/requests/r1"); };
    const names = async () => { await screen.findByRole("option", { name: /نصب ویندوز/ }); return [...document.querySelectorAll("optgroup")].map((g) => `${g.label}:${g.children.length}`); };
    const home = at({ visitChoice: "visit" });
    expect(await names()).toEqual(["ویندوز:1", "نرم‌افزار:1"]);
    home.unmount();
    // booked for the office after all: the booked place counts
    const moved = at({ visitChoice: "visit", appointmentKind: "office" });
    expect(await names()).toEqual(["ویندوز:1", "نرم‌افزار:1", "سخت‌افزار:1"]);
    moved.unmount();
  });
  it("a service without a fixed price asks for the amount and why, and sends both with the service", async () => {
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [] }, { type: "onsite", visitChoice: "office" })];
    routes["POST /api/requests/r1/quote"] = () => [201, {}];
    show("/dashboard/tech/requests/r1");
    expect((await screen.findByRole("option", { name: /تعمیر مادربرد/ })).textContent).toContain("قیمت بعد از بررسی");
    fireEvent.change(screen.getByLabelText("کار", { selector: "select" }), { target: { value: "p9" } });
    const send = screen.getByRole("button", { name: "فرستادن قیمت" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("تعداد اعتبار"), { target: { value: "۲۰۰" } });
    fireEvent.change(screen.getByLabelText("دلیل قیمت"), { target: { value: "تعویض قطعه" } });
    fireEvent.click(send);
    await waitFor(() => expect(body("/api/requests/r1/quote")).toEqual({ priceItemId: "p9", credits: 200, reason: "تعویض قطعه" }));
  });
  it("a refused price reads the list again: a service that lost its fixed price now asks for the amount", async () => {
    let lost = false;
    routes["GET /api/price-items"] = () => [200, lost ? PRICES.map((p) => ({ ...p, credits: null })) : PRICES];
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [] })];
    routes["POST /api/requests/r1/quote"] = () => { lost = true; return [400, { message: "INVALID_QUOTE" }]; };
    show("/dashboard/tech/requests/r1");
    await screen.findByRole("option", { name: /نصب یا راه‌اندازی یک نرم‌افزار/ });
    fireEvent.change(screen.getByLabelText("کار", { selector: "select" }), { target: { value: "p1" } });
    fireEvent.click(screen.getByRole("button", { name: "فرستادن قیمت" }));
    expect(await screen.findByLabelText("تعداد اعتبار")).toBeTruthy();
  });
  it("custom quote requires a reason before sending", async () => {
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [] })];
    show("/dashboard/tech/requests/r1");
    fireEvent.change(await screen.findByLabelText("کار", { selector: "select" }), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("تعداد اعتبار"), { target: { value: "۴۰" } });
    expect((screen.getByRole("button", { name: "فرستادن قیمت" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("دلیل قیمت"), { target: { value: "دو نرم‌افزار" } });
    fireEvent.click(screen.getByRole("button", { name: "فرستادن قیمت" }));
    await waitFor(() => expect(body("/api/requests/r1/quote")).toEqual({ credits: 40, reason: "دو نرم‌افزار" }));
  });
  it("each service has its own buttons, and shows what it pays", async () => {
    const quotes = [QUOTE({ payToman: 147000 }), QUOTE({ id: "q2", priceItemId: "p2", priceItemName: "ایمیل", quantity: 2, status: "sent", credits: 60, listCredits: 60, payMethod: null }), QUOTE({ id: "q3", priceItemId: "p3", priceItemName: "شبکه", status: "sent", credits: 45, listCredits: 45, payMethod: null }),
      QUOTE({ id: "q5", priceItemId: "p5", priceItemName: "آنتی‌ویروس", status: "done" })];
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes })];
    show("/dashboard/tech/requests/r1");
    expect(await screen.findByText("مشتری قبول کرد · سهم تو ۱۴۷٬۰۰۰ تومان")).toBeTruthy();
    expect(screen.getByText("منتظر جواب مشتری: ۱۰۵ اعتبار")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "انجام شد: نصب یا راه‌اندازی یک نرم‌افزار" }));
    await waitFor(() => expect(body("/api/requests/r1/quotes/q1/done")).toEqual({}));
    fireEvent.click(screen.getByRole("button", { name: "انجام نشد: نصب یا راه‌اندازی یک نرم‌افزار" }));
    await waitFor(() => expect(body("/api/requests/r1/quotes/q1/not-done")).toEqual({}));
    fireEvent.click(screen.getByRole("button", { name: "حذف: ایمیل × ۲" }));
    await waitFor(() => expect(body("/api/requests/r1/quotes/q2/remove")).toEqual({}));
    expect(screen.queryByRole("button", { name: /آنتی‌ویروس/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /نصب یا راه‌اندازی/ })).toBeNull();   // already on the list
  });
  it("the number belongs to the chosen service: another choice starts at one again", async () => {
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [] })];
    show("/dashboard/tech/requests/r1");
    await screen.findByRole("option", { name: /نصب یا راه‌اندازی/ });
    const pick = screen.getByLabelText("کار", { selector: "select" });
    fireEvent.change(pick, { target: { value: "p1" } });
    fireEvent.change(screen.getByLabelText("تعداد"), { target: { value: "۳" } });
    fireEvent.change(pick, { target: { value: "" } });
    fireEvent.change(pick, { target: { value: "p1" } });
    expect((screen.getByLabelText("تعداد") as HTMLInputElement).value).toBe("1");
  });
  it("services the customer asked for: sent as they are, or with the amount; one more needs a why", async () => {
    const asked = { status: "asked", byCustomer: true, payMethod: null };
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [QUOTE({ ...asked, id: "a1", priceItemId: "p4", priceItemName: "ویندوز" }), QUOTE({ ...asked, id: "a2", priceItemId: "p9", priceItemName: "تعمیر", listCredits: 0, credits: 0 })] })];
    routes["POST /api/requests/r1/quotes/a1/send"] = () => [200, { id: "a1", status: "sent", short: true }];
    show("/dashboard/tech/requests/r1");
    const send2 = await screen.findByRole("button", { name: "فرستادن قیمت: تعمیر" }) as HTMLButtonElement;
    expect(send2.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "فرستادن قیمت: ویندوز" }));
    expect(await screen.findByText("مشتری اعتبار کافی ندارد؛ بعد از خرید خودش قبول می‌کند.")).toBeTruthy();
    expect(body("/api/requests/r1/quotes/a1/send")).toEqual({});
    fireEvent.change(screen.getByLabelText("تعداد اعتبار"), { target: { value: "۲۰۰" } });
    fireEvent.change(screen.getByLabelText("دلیل قیمت"), { target: { value: "تعویض قطعه" } });
    fireEvent.click(send2);
    await waitFor(() => expect(body("/api/requests/r1/quotes/a2/send")).toEqual({ credits: 200, reason: "تعویض قطعه" }));
    await screen.findByRole("option", { name: /نصب یا راه‌اندازی/ });
    fireEvent.change(screen.getByLabelText("کار", { selector: "select" }), { target: { value: "p1" } });
    const add = screen.getByRole("button", { name: "فرستادن قیمت" }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("چرا این خدمت لازم است؟ (مشتری می‌بیند)"), { target: { value: "بدون آن کار نمی‌کند" } });
    fireEvent.change(screen.getByLabelText("تعداد"), { target: { value: "۳" } });
    fireEvent.click(add);
    await waitFor(() => expect(body("/api/requests/r1/quote")).toEqual({ priceItemId: "p1", count: 3, reason: "بدون آن کار نمی‌کند" }));
  });
  it("no-show requires a reason", async () => {
    const fee = QUOTE({ id: "v1", kind: "visit_fee", credits: 50, listCredits: 50, priceItemName: null });
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [fee] }, { type: "onsite", status: "appointment_scheduled" })];
    show("/dashboard/tech/requests/r1");
    expect(await screen.findByRole("button", { name: "کارشناس رسید" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "مشتری نبود" }));
    expect((screen.getByRole("button", { name: "ثبت نبودن مشتری" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("چه شد؟"), { target: { value: "کسی در خانه نبود" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت نبودن مشتری" }));
    await waitFor(() => expect(body("/api/requests/r1/visit/no-show")).toEqual({ reason: "کسی در خانه نبود" }));
  });
  it("technician home shows what is owed to the company", async () => {
    routes["GET /api/queue"] = () => [200, { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [] }];
    routes["GET /api/technician/wallet"] = () => [200, { available: -94500, waiting: 0, owed: 94500, debtLimitToman: 2000000, minWithdrawalToman: 500000, lines: [] }];
    routes["GET /api/presence/me"] = () => [200, { available: false }];
    show("/dashboard/tech");
    expect(await screen.findByText(/بدهی به شرکت: ۹۴٬۵۰۰ تومان/)).toBeTruthy();
  });
  it("admin sees money read-only", async () => {
    me = ADMIN;
    routes["GET /api/requests/r1"] = () => [200, DETAIL({ freeCheck: null, quotes: [QUOTE()] })];
    routes["GET /api/admin/technicians"] = () => [200, []];
    show("/dashboard/office/requests/r1");
    expect(await screen.findByText(/نصب یا راه‌اندازی یک نرم‌افزار/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "انجام شد" })).toBeNull();
  });
});
