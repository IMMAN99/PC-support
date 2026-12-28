import { puzzleResponse } from "./hcPuzzle";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
const TECH = { id: "t1", email: "tech@example.test", name: "کارشناس", role: "technician", isSenior: false, twoFactorEnabled: false };
const AT = "2026-10-20T08:00:00Z";

type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: object | null;
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];

beforeEach(() => {
  me = CUSTOMER; routes = {}; calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/human-check") return puzzleResponse();
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? (me ? [200, me] : [401, { message: "Unauthorized" }])
      : routes[`${method} ${url}`]?.(body) ?? [404, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});

function Where() { return <output data-testid="where">{useLocation().pathname}</output>; }
function show(path: string) {
  return render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /><Where /></MemoryRouter></SessionProvider>);
}
const where = () => screen.getByTestId("where").textContent;
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);

function detail(status: string, events: object[] = []) {
  return { code: "PC-AAA111", type: "remote", status, category: "شبکه، اینترنت و وای‌فای", description: "وای‌فای وصل نمی‌شود", os: "ویندوز ۱۰ / ۱۱",
    tool: "anydesk", contactMethod: "phone", preferredDate: null, preferredSlot: null, visitChoice: null, address: null,
    publicNote: null, appointment: null, createdAt: AT, events: [{ toStatus: "new", createdAt: AT, byCustomer: false, note: null }, ...events] };
}

describe("customer sign-in by SMS code", () => {
  it("phone → code → lands on /customer; never asks the dev outbox", async () => {
    me = null;
    routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }];
    routes["POST /api/auth/phone-number/verify"] = () => { me = CUSTOMER; return [200, { status: true, token: "t", user: {} }]; };
    routes["GET /api/customer/requests"] = () => [200, []];
    show("/customer/signin");
    expect(await screen.findByRole("heading", { name: "ورود با شمارهٔ موبایل" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("شمارهٔ موبایل"), { target: { value: "۰۹۱۲۰۰۰۰۰۰۰" } });
    fireEvent.click(screen.getByRole("button", { name: "فرستادن کد" }));
    expect(await screen.findByText("کد ۶ رقمی را که به شماره‌ات پیامک شد بنویس.")).toBeInTheDocument();
    fireEvent.change(screen.getAllByLabelText(/^رقم [۱-۶] از ۶$/)[0], { target: { value: "۱۲۳۴۵۶" } });
    fireEvent.click(screen.getByRole("button", { name: "ورود" }));
    await waitFor(() => expect(where()).toBe("/customer"));
    expect(sent("POST", "/api/auth/phone-number/send-otp")[0].body).toEqual({ phoneNumber: "09120000000" });
    expect(sent("POST", "/api/auth/phone-number/verify")[0].body).toEqual({ phoneNumber: "09120000000", code: "123456" });
    expect(calls.some((c) => c.url.includes("/api/dev/outbox"))).toBe(false);
  });

  it("says plainly when the code is wrong or too many codes were asked for", async () => {
    me = null;
    let sends = 0;
    routes["POST /api/auth/phone-number/send-otp"] = () => (++sends > 1 ? [429, { message: "TOO_MANY_CODES" }] : [200, { status: true }]);
    routes["POST /api/auth/phone-number/verify"] = () => [400, { code: "INVALID_OTP", message: "Invalid OTP" }];
    show("/customer/signin");
    fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل"), { target: { value: "09120000000" } });
    fireEvent.click(screen.getByRole("button", { name: "فرستادن کد" }));
    fireEvent.change((await screen.findAllByLabelText(/^رقم [۱-۶] از ۶$/))[0], { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "ورود" }));
    expect(await screen.findByText("کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "شمارهٔ دیگر" }));
    fireEvent.click(await screen.findByRole("button", { name: "فرستادن کد" }));
    expect(await screen.findByText("تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.")).toBeInTheDocument();
  });

  it("the staff sign-in page offers the customer choice", async () => {
    me = null;
    show("/signin");
    fireEvent.click(await screen.findByRole("tab", { name: "مشتری" }));
    await waitFor(() => expect(where()).toBe("/customer/signin"));
  });
});

describe("customer panel", () => {
  it("home lists the requests with Persian status names", async () => {
    routes["GET /api/customer/requests"] = () => [200, [
      { code: "PC-AAA111", type: "remote", status: "waiting_customer", category: "شبکه", createdAt: AT, updatedAt: AT },
      { code: "PC-BBB222", type: "onsite", status: "new", category: "ارتقای رم", createdAt: AT, updatedAt: AT },
      { code: "PC-CCC222", type: "onsite", status: "appointment_scheduled", hasTime: false, category: "ارتقای SSD", createdAt: AT, updatedAt: AT },
    ]];
    show("/customer");
    expect(await screen.findByText("منتظر تو هستیم")).toBeInTheDocument();
    expect(screen.getByText("ثبت شد؛ منتظر کارشناس")).toBeInTheDocument();
    expect(screen.getByText("منتظر تعیین وقت")).toBeInTheDocument();
    expect(screen.queryByText(/نوبت حضوری هماهنگ شد/)).toBeNull();
    expect(screen.getByRole("link", { name: "شبکه" })).toHaveAttribute("href", "/customer/requests/PC-AAA111");
    for (const l of screen.getAllByRole("link", { name: "درخواست جدید" })) expect(l).toHaveAttribute("href", "/customer/new");   // header CTA and page button
    // the customer's own links in the bar
    expect(screen.getAllByRole("link", { name: "اطلاعات من" })[0]).toHaveAttribute("href", "/customer/info");
  });

  it("detail shows cancel only while the request is new, and asks first", async () => {
    let status = "assigned";
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail(status)];
    routes["POST /api/customer/requests/PC-AAA111/cancel"] = () => { status = "cancelled"; return [200, { code: "PC-AAA111", status }]; };
    const first = show("/customer/requests/PC-AAA111");
    expect(await screen.findByText("کارشناس درخواستت را برداشت")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "لغو" })).toBeNull();
    first.unmount();

    status = "new";
    show("/customer/requests/PC-AAA111");
    fireEvent.click(await screen.findByRole("button", { name: "لغو" }));
    const dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText("این درخواست لغو شود؟")).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "لغو درخواست" }));
    expect(await screen.findAllByText("لغو شد")).not.toHaveLength(0);
    expect(sent("POST", "/api/customer/requests/PC-AAA111/cancel")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "لغو" })).toBeNull();
  });

  it("note form posts and shows the note", async () => {
    const events: object[] = [];
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail("in_progress", events)];
    routes["POST /api/customer/requests/PC-AAA111/notes"] = (b) => { events.push({ toStatus: "in_progress", createdAt: AT, byCustomer: true, note: b!.body }); return [201, {}]; };
    show("/customer/requests/PC-AAA111");
    fireEvent.change(await screen.findByLabelText("یادداشت برای کارشناس"), { target: { value: "رمز وای‌فای را عوض کردم" } });
    fireEvent.click(screen.getByRole("button", { name: "افزودن یادداشت" }));
    expect(await screen.findByText(/یادداشت تو: رمز وای‌فای را عوض کردم/)).toBeInTheDocument();
    expect(sent("POST", "/api/customer/requests/PC-AAA111/notes")[0].body).toEqual({ body: "رمز وای‌فای را عوض کردم" });
    expect(screen.getByLabelText("یادداشت برای کارشناس")).toHaveValue("");
  });

  it("an erased request says «پاک شده» instead of blank details", async () => {
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, { ...detail("resolved", [{ toStatus: "in_progress", createdAt: AT, byCustomer: true, note: null }]),
      type: "onsite", description: "", os: null, tool: null, contactMethod: null, visitChoice: "visit", address: null, erased: true }];
    show("/customer/requests/PC-AAA111");
    expect(await screen.findByText("پاک شده")).toBeInTheDocument();          // description
    expect(screen.getByText("نشانی: پاک شده")).toBeInTheDocument();
    expect(screen.getByText(/یادداشت تو: پاک شده/)).toBeInTheDocument();
  });

  it("new request is pre-filled from the profile and posts the website's body shape", async () => {
    routes["GET /api/customer/me"] = () => [200, { name: "سارا", phone: "09120000000", contactMethod: "whatsapp", address: "تهران، خیابان آزادی",
      devices: [{ id: "d1", label: "لپ‌تاپ کار", os: "مک (macOS)", tool: "dorsandesk", remoteId: null }] }];
    routes["POST /api/requests"] = () => [201, { code: "PC-CCC333" }];
    routes["GET /api/customer/requests/PC-CCC333"] = () => [200, { ...detail("new"), code: "PC-CCC333" }];
    show("/customer/new");
    expect(await screen.findByDisplayValue("سارا")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("دستگاه"), { target: { value: "d1" } });
    fireEvent.change(screen.getByLabelText("مشکلت را کوتاه بنویس"), { target: { value: "صدا ندارد" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /اجازه می‌دهم/ }));
    fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" }));
    await waitFor(() => expect(where()).toBe("/customer/requests/PC-CCC333"));
    expect(sent("POST", "/api/requests")[0].body).toEqual({ type: "remote", name: "سارا", services: [],
      description: "صدا ندارد", os: "مک (macOS)", tool: "dorsandesk", contactMethod: "whatsapp", consent: true, clientKey: expect.stringMatching(/^[A-Za-z0-9-]{8,64}$/) });
  });

  it("in-person request posts date, slot, visit choice and the address only for a visit", async () => {
    routes["GET /api/customer/me"] = () => [200, { name: "سارا", phone: "09120000000", contactMethod: null, address: "تهران، خیابان آزادی", devices: [] }];
    routes["POST /api/requests"] = () => [201, { code: "PC-DDD444" }];
    routes["GET /api/office-days"] = () => [200, { days: [{ day: "2026-12-26", slots: [0, 1] }] }];
    routes["GET /api/customer/requests/PC-DDD444"] = () => [200, { ...detail("new"), code: "PC-DDD444" }];
    show("/customer/new");
    fireEvent.click(await screen.findByRole("radio", { name: "حضوری" }));
    expect(screen.getByRole("button", { name: "ثبت درخواست" })).toBeDisabled(); // a day first
    fireEvent.click(await screen.findByRole("button", { name: "شنبه ۵ دی" }));
    fireEvent.click(screen.getByRole("radio", { name: "کارشناس پیش من بیاید" }));
    expect(screen.getByLabelText(/نشانی/)).toHaveValue("تهران، خیابان آزادی");
    fireEvent.change(screen.getByLabelText("محله"), { target: { value: " ونک " } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" }));
    await waitFor(() => expect(where()).toBe("/customer/requests/PC-DDD444"));
    expect(sent("POST", "/api/requests")[0].body).toEqual({ type: "onsite", name: "سارا", services: [], description: "",
      preferredDay: "2026-12-26", preferredSlot: "۱۰:۰۰ الی ۱۳:۰۰", visitChoice: "visit", address: "تهران، خیابان آزادی", neighbourhood: "ونک", clientKey: expect.any(String) });
  });

  it("a retry after a lost answer sends the same clientKey, so the server makes one request (audit F-22)", async () => {
    routes["GET /api/customer/me"] = () => [200, { name: "سارا", phone: "09120000000", contactMethod: null, address: null, devices: [] }];
    let n = 0;
    routes["POST /api/requests"] = () => (++n === 1 ? [500, { message: "Internal server error" }] : [201, { code: "PC-EEE555" }]);
    routes["GET /api/customer/requests/PC-EEE555"] = () => [200, { ...detail("new"), code: "PC-EEE555" }];
    show("/customer/new");
    fireEvent.change(await screen.findByLabelText("مشکلت را کوتاه بنویس"), { target: { value: "صدا ندارد" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /اجازه می‌دهم/ }));
    fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" }));
    await waitFor(() => expect(sent("POST", "/api/requests")).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "ثبت درخواست" }));
    await waitFor(() => expect(where()).toBe("/customer/requests/PC-EEE555"));
    const [first, second] = sent("POST", "/api/requests").map((c) => (c.body as { clientKey?: string }).clientKey);
    expect(first).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    expect(second).toBe(first);
  });

  it("info page saves the profile and adds and removes a device", async () => {
    routes["GET /api/customer/me"] = () => [200, { name: "سارا", phone: "09120000000", contactMethod: "phone", address: null,
      devices: [{ id: "d1", label: "لپ‌تاپ کار", os: "ویندوز ۱۰ / ۱۱", tool: "anydesk", remoteId: "123 456 789" }] }];
    routes["PATCH /api/customer/me"] = (b) => [200, { ...b, phone: "09120000000", devices: [] }];
    routes["POST /api/customer/devices"] = (b) => [201, { id: "d2", ...b }];
    routes["DELETE /api/customer/devices/d1"] = () => [204];
    show("/customer/info");
    fireEvent.change(await screen.findByLabelText("نام و نام خانوادگی"), { target: { value: "سارا محمدی" } });
    fireEvent.change(screen.getByLabelText("روش تماس دلخواه"), { target: { value: "whatsapp" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیره" }));
    expect(await screen.findByText("ذخیره شد.")).toBeInTheDocument();
    expect(sent("PATCH", "/api/customer/me")[0].body).toEqual({ name: "سارا محمدی", contactMethod: "whatsapp", address: "" });

    fireEvent.change(screen.getByLabelText("نام دستگاه"), { target: { value: "کامپیوتر خانه" } });
    fireEvent.change(screen.getByLabelText("برنامهٔ اتصال"), { target: { value: "dorsandesk" } });
    fireEvent.click(screen.getByRole("button", { name: "افزودن دستگاه" }));
    expect(await screen.findByText("کامپیوتر خانه")).toBeInTheDocument();
    expect(sent("POST", "/api/customer/devices")[0].body).toMatchObject({ label: "کامپیوتر خانه", tool: "dorsandesk" });

    const row = screen.getByText("لپ‌تاپ کار").closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "حذف" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "حذف دستگاه" }));
    await waitFor(() => expect(screen.queryByText("لپ‌تاپ کار")).toBeNull());
    expect(sent("DELETE", "/api/customer/devices/d1")).toHaveLength(1);
  });

  it("delete account asks twice with the exact text, then returns to the customer sign-in", async () => {
    routes["GET /api/customer/me"] = () => [200, { name: "سارا", phone: "09120000000", contactMethod: null, address: null, devices: [] }];
    routes["DELETE /api/customer/me"] = () => { me = null; return [204]; };
    show("/customer/info");
    fireEvent.click(await screen.findByRole("button", { name: "حذف حساب" }));
    const dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText("حسابت و دستگاه‌هایت پاک می‌شوند. درخواست‌ها طبق قانون نگهداری ۱۲ ماهه پاک می‌شوند.")).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "انصراف" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sent("DELETE", "/api/customer/me")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "حذف حساب" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "پاک کردن حساب" }));
    await waitFor(() => expect(where()).toBe("/customer/signin"));
    expect(sent("DELETE", "/api/customer/me")).toHaveLength(1);
  });

  it("a technician opening /customer sees their own requests as a customer", async () => {
    me = TECH;
    show("/customer");
    await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/customer/requests"))).toBe(true));
    expect(where()).toBe("/customer");
  });

  it("signed out, /customer goes to the customer sign-in", async () => {
    me = null;
    show("/customer");
    await waitFor(() => expect(where()).toBe("/customer/signin"));
  });
});

describe("technician request detail", () => {
  it("shows customer notes as «مشتری: …» and the customer's devices", async () => {
    me = TECH;
    routes["GET /api/requests/r1"] = () => [200, { id: "r1", code: "PC-AAA111", type: "remote", status: "in_progress", category: "شبکه", os: null, tool: null,
      description: "", customerName: "سارا", hasPhone: true, contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: null,
      address: null, escalationNote: null, appointmentKind: null, appointmentAt: null, appointmentNote: null, publicNote: null, closingNote: null,
      waitingSince: null, isSample: false, createdAt: AT, assignee: null,
      events: [{ id: "e1", fromStatus: "in_progress", toStatus: "in_progress", note: "رمز را عوض کردم", byCustomer: true, createdAt: AT }],
      customerDevices: [{ id: "d1", label: "لپ‌تاپ کار", os: "ویندوز ۱۰ / ۱۱", tool: "anydesk", remoteId: "123 456 789" }] }];
    routes["POST /api/requests/r1/phone"] = () => [200, { customerPhone: "09120000000" }];
    show("/technician/requests/r1");
    expect(await screen.findByText(/مشتری: رمز را عوض کردم/)).toBeInTheDocument();
    expect(screen.getByText(/لپ‌تاپ کار/)).toBeInTheDocument();
    expect(screen.getByText("123 456 789")).toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith("/phone"))).toBe(false);   // asked for only by pressing
    fireEvent.click(screen.getByRole("button", { name: "نمایش شماره" }));
    const tel = await screen.findByText("۰۹۱۲۰۰۰۰۰۰۰");
    expect(tel).toHaveFocus();
    expect(screen.queryByRole("button", { name: "نمایش شماره" })).toBeNull();
    expect(tel).toHaveAttribute("href", "tel:09120000000");   // F-19: Persian digits shown, dialable link stays Latin
  });
});

describe("F-19 customer greeting", () => {
  it("never shows a mobile number; a customer without a name gets plain «سلام»", async () => {
    me = { ...CUSTOMER, name: "09120000000" };
    routes["GET /api/customer/requests"] = () => [200, []];
    show("/customer");
    expect(await screen.findByRole("heading", { level: 1, name: "سلام" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/0912/);
  });
});
