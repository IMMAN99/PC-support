import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const CUSTOMER = { id: "c1", email: "c@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
const TECH = { ...CUSTOMER, id: "t1", email: "t@x.example", role: "technician", username: "ali", displayUsername: "ali", phoneNumber: "09120000001", applicationStatus: "approved" };
const ADMIN = { ...TECH, id: "a1", role: "admin", twoFactorEnabled: true, applicationStatus: null };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: typeof CUSTOMER, routes: Record<string, Handler>, calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];
const DAYS = [{ day: "2027-01-02", slots: [0, 1] }];
const TEXT = "فن لپ‌تاپ خراب است و باید عوض شود";
const WIN = { id: "p4", name: "نصب ویندوز و درایورها", group: "windows", place: "in_person", credits: 90 };

beforeEach(() => {
  calls = [];
  routes = { "GET /api/office-days": () => [200, { days: DAYS }], "GET /api/customer/credit-check": () => [200, { available: 80, freeUrgent: false, paying: false }],
    "GET /api/customer/me": () => [200, { name: "سارا", phone: "0912", contactMethod: null, address: "خیابان آزمایشی ۱", devices: [] }], "GET /api/price-items": () => [200, [WIN]] };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [200, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const sent = (url: string) => calls.filter((c) => c.method === "POST" && c.url === url).map((c) => c.body);

describe("the customer chooses after a handover", () => {
  const R = "/api/customer/requests/PC-1";
  const detail = (handover: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({ code: "PC-1", type: "remote", status: "awaiting_choice", category: "ویندوز", description: "x", os: null, tool: null, contactMethod: null,
    preferredDate: null, preferredSlot: null, visitChoice: null, address: null, publicNote: null, appointment: null, createdAt: "2026-12-28T07:00:00Z", events: [],
    money: { quotes: [], home: false, confirmHours: 48, disputeHours: 48, creditToman: 7000, welcome: { percent: 0, left: 0 } }, handover: { text: TEXT, fee: 50, officeOnly: false, ...handover }, ...over });
  beforeEach(() => { me = CUSTOMER; routes[`GET ${R}`] = () => [200, detail()]; });
  const send = () => screen.getByRole("button", { name: "فرستادن درخواست حضوری" });
  const pickDay = async () => { await screen.findByText("روز پیشنهادی"); fireEvent.click((await screen.findAllByRole("button")).find((b) => b.className === "day" && !(b as HTMLButtonElement).disabled)!); };

  it("office: reads the text, picks a day, agrees and sends", async () => {
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByRole("heading", { name: "کارشناس می‌گوید این مشکل حضوری حل می‌شود" })).toBeTruthy();
    expect(screen.getByText(TEXT)).toBeTruthy();
    expect(screen.getByText("منتظر انتخاب توست")).toBeTruthy();
    expect(send()).toBeDisabled();
    await pickDay();
    expect(send()).toBeDisabled();
    fireEvent.click(screen.getByLabelText("توضیح کارشناس را خواندم و دستگاه را به دفتر می‌آورم."));
    fireEvent.change(screen.getByLabelText("توضیح تو (اختیاری)"), { target: { value: " صبح بهتر است " } });
    fireEvent.click(send());
    await waitFor(() => expect(sent(`${R}/place`)).toEqual([{ place: "office", day: "2027-01-02", slot: 0, agreed: true, note: "صبح بهتر است" }]));
  });

  it("home: address, neighbourhood and the cost; the tick belongs to the choice it was given for", async () => {
    show("/dashboard/my/requests/PC-1");
    await pickDay();
    fireEvent.click(screen.getByLabelText(/دستگاه را به دفتر می‌آورم\.$/));
    fireEvent.click(screen.getByLabelText("کارشناس پیش من بیاید"));
    expect(await screen.findByText("اعتبار تو ۸۰ است؛ کافی است.")).toBeTruthy();
    const tick = screen.getByLabelText("توضیح کارشناس را خواندم و هزینهٔ آمدن (۵۰ اعتبار) را قبول دارم. ممکن است کارشناس دیگری بیاید.") as HTMLInputElement;
    expect(tick.checked).toBe(false);
    fireEvent.click(tick);
    expect((screen.getByLabelText(/^نشانی/) as HTMLTextAreaElement).value).toBe("خیابان آزمایشی ۱");
    fireEvent.change(screen.getByLabelText("محله"), { target: { value: "یوسف‌آباد" } });
    fireEvent.click(send());
    await waitFor(() => expect(sent(`${R}/place`)).toEqual([{ place: "visit", day: "2027-01-02", slot: 0, agreed: true, address: "خیابان آزمایشی ۱", neighbourhood: "یوسف‌آباد", cost: 50 }]));
  });

  it("too little credit stops the home visit, not the office", async () => {
    routes["GET /api/customer/credit-check"] = () => [200, { available: 10, freeUrgent: false, paying: false }];
    show("/dashboard/my/requests/PC-1");
    await pickDay();
    fireEvent.click(screen.getByLabelText("کارشناس پیش من بیاید"));
    expect(await screen.findByText(/۴۰ کم داری/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(send()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "دستگاه را به دفتر می‌آورم" }));
    fireEvent.click(screen.getByRole("checkbox"));
    expect(send()).toBeEnabled();
  });

  it("an office-only service closes the home visit; a changed cost shows the new one", async () => {
    let fee = 50;
    routes[`GET ${R}`] = () => [200, detail({ fee, officeOnly: fee === 70 })];
    routes[`POST ${R}/place`] = () => { fee = 70; return [409, { message: "COST_CHANGED:70" }]; };
    show("/dashboard/my/requests/PC-1");
    await pickDay();
    fireEvent.click(screen.getByLabelText("کارشناس پیش من بیاید"));
    fireEvent.change(screen.getByLabelText("محله"), { target: { value: "ونک" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(send());
    expect(await screen.findByText("هزینهٔ آمدن عوض شد: ۷۰ اعتبار. دوباره ببین و تأیید کن.")).toBeTruthy();
    await waitFor(() => expect(screen.getByLabelText("کارشناس پیش من بیاید")).toBeDisabled());
    expect(screen.getByText("این کار فقط در دفتر انجام می‌شود.")).toBeTruthy();
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  });

  it("an erased request's history says what the customer chose, not that a note was erased", async () => {
    const at = (toStatus: string, byCustomer = false) => ({ toStatus, byCustomer, createdAt: "2026-12-28T07:00:00Z", note: null });
    routes[`GET ${R}`] = () => [200, detail({}, { status: "resolved", erased: true, handover: null, events: [at("new"), at("awaiting_choice"), at("resolved", true)] })];
    show("/dashboard/my/requests/PC-1");
    await screen.findByRole("heading", { name: "تاریخچه" });
    expect(screen.queryByText(/یادداشت تو/)).toBeNull();
  });

  it("no in-person service: back to online help, or close", async () => {
    show("/dashboard/my/requests/PC-1");
    fireEvent.click(await screen.findByRole("button", { name: "خدمات حضوری نمی‌خواهم" }));
    fireEvent.click(screen.getByRole("button", { name: "ادامهٔ کمک آنلاین" }));
    await waitFor(() => expect(sent(`${R}/online`)).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "بستن درخواست" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "بستن درخواست" }));
    await waitFor(() => expect(sent(`${R}/close`)).toHaveLength(1));
  });

  it("the list puts it first as the customer's turn, and the old link to a second request is gone", async () => {
    const row = (code: string, status: string) => ({ code, type: "remote", status, category: code, createdAt: "2026-12-28T07:00:00Z" });
    routes["GET /api/customer/requests"] = () => [200, [row("PC-9", "in_progress"), row("PC-1", "awaiting_choice")]];
    const list = show("/dashboard/my");
    expect(await screen.findByText("یک درخواست منتظر جواب توست.")).toBeTruthy();
    expect(screen.getByText(/درخواست را باز کن و دفتر یا خانه را انتخاب کن/)).toBeTruthy();
    expect(list.container.querySelector(".req-card")?.textContent).toContain("PC-1");
    list.unmount();
    const failed = { id: "q1", kind: "job", status: "not_fixed", listCredits: 30, offPercent: 0, credits: 30, reason: null, quantity: 1, priceItemId: "p1", byCustomer: false, toldAt: null, priceItemName: "x", payMethod: "credits",
      tomanValue: 1, doneAt: null, chargedAt: null, refundedAt: null, createdAt: "2026-12-17T08:00:00Z", dispute: null };
    routes[`GET ${R}`] = () => [200, detail({}, { money: { ...detail().money, quotes: [failed] } })];
    show("/dashboard/my/requests/PC-1");
    await screen.findByText("انجام نشد و اعتباری برداشته نشد.");
    expect(screen.queryByRole("link", { name: "رزرو نوبت حضوری" })).toBeNull();
  });
});

describe("staff and a handover", () => {
  const detail = (over: Record<string, unknown> = {}) => ({ id: "r1", code: "PC-1", type: "remote", status: "in_progress", category: "x", os: null, tool: null, description: "x", customerName: "علی", hasPhone: false, contactMethod: null,
    preferredDate: null, preferredSlot: null, visitChoice: null, address: null, escalationNote: null, appointmentKind: null, appointmentAt: null, appointmentNote: null, publicNote: null, closingNote: null, waitingSince: null, isSample: false,
    createdAt: "2026-12-28T07:00:00Z", assignee: { id: "t1", name: "علی" }, events: [], money: { freeCheck: null, quotes: [] }, ...over });
  const open = async () => fireEvent.click(await screen.findByRole("button", { name: "نیاز به خدمات حضوری" }));

  it("the technician writes both texts, adds a service and is back at the queue", async () => {
    me = TECH; routes["GET /api/requests/r1"] = () => [200, detail()];
    show("/dashboard/tech/requests/r1");
    await open();
    expect(screen.queryByRole("button", { name: "نوبت حضوری" })).toBeNull();
    expect(screen.getByText(/خدمتی را که تمام کرده‌ای اول «انجام شد» بزن/)).toBeTruthy();
    const form = within(screen.getByRole("group", { name: "نیاز به خدمات حضوری" })), send = form.getByRole("button", { name: "فرستادن برای مشتری" });
    expect(send).toBeDisabled();
    fireEvent.change(form.getByLabelText(/مشتری می‌خواند/), { target: { value: TEXT } });
    fireEvent.change(form.getByLabelText(/مشتری نمی‌بیند/), { target: { value: "فن یدک" } });
    await form.findByRole("option", { name: /نصب ویندوز/ });
    fireEvent.change(form.getByLabelText("خدمت‌های لازم (اختیاری)"), { target: { value: "p4" } });
    fireEvent.change(form.getByLabelText("تعداد: نصب ویندوز و درایورها"), { target: { value: "2" } });
    fireEvent.click(send);
    await waitFor(() => expect(sent("/api/requests/r1/handover")).toEqual([{ text: TEXT, note: "فن یدک", services: [{ id: "p4", count: 2 }] }]));
    expect(await screen.findByRole("heading", { name: "صف درخواست‌ها" })).toBeTruthy();
  });

  it("still sends without the service list", async () => {
    me = TECH; routes["GET /api/requests/r1"] = () => [200, detail()]; routes["GET /api/price-items"] = () => [500, {}];
    show("/dashboard/tech/requests/r1");
    await open();
    fireEvent.change(screen.getByLabelText(/مشتری می‌خواند/), { target: { value: TEXT } });
    fireEvent.click(screen.getByRole("button", { name: "فرستادن برای مشتری" }));
    await waitFor(() => expect(sent("/api/requests/r1/handover")).toEqual([{ text: TEXT, services: [] }]));
  });

  it("an in-person request has the time button without a place to choose, and shows the texts", async () => {
    me = TECH; routes["GET /api/requests/r1"] = () => [200, detail({ type: "onsite", status: "assigned", visitChoice: "visit", neighbourhood: "ونک", handoverText: TEXT, handoverNote: "فن یدک", choiceNote: "زنگ دوم" })];
    show("/dashboard/tech/requests/r1");
    fireEvent.click(await screen.findByRole("button", { name: "نوبت حضوری" }));
    expect(screen.queryByLabelText("نوع")).toBeNull();
    expect(screen.getByText("محله: ونک")).toBeTruthy();
    expect(screen.getByText(/فن یدک/)).toBeTruthy(); expect(screen.getByText(/زنگ دوم/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "نیاز به خدمات حضوری" })).toBeNull();
  });

  it("customer service returns a mistaken one; who may not, doesn't see the button", async () => {
    me = ADMIN; routes["GET /api/requests/r1"] = () => [200, detail({ status: "awaiting_choice", assignee: null })];
    routes["GET /api/me/permissions"] = () => [200, { admin: false, jobs: [], actions: ["requests.view_all", "reservations.handle"] }];
    const page = show("/dashboard/office/requests/r1");
    expect(await screen.findByText("منتظر انتخاب مشتری")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "برگشت به صف آنلاین" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "برگشت به صف آنلاین" }));
    await waitFor(() => expect(sent("/api/admin/requests/r1/online")).toHaveLength(1));
    page.unmount();
    routes["GET /api/me/permissions"] = () => [200, { admin: false, jobs: [], actions: ["requests.view_all", "requests.assign"] }];
    show("/dashboard/office/requests/r1");
    await screen.findByText("منتظر انتخاب مشتری");
    await waitFor(() => expect(screen.queryByRole("button", { name: "برگشت به صف آنلاین" })).toBeNull());
  });

  it("the queue shows the work, the neighbourhood and the day", async () => {
    me = TECH;
    routes["GET /api/queue"] = () => [200, { isSenior: false, escalated: [], mine: null, appointments: [], waiting: [{ id: "r1", code: "PC-1", type: "onsite", category: "ویندوز", os: null, tool: null, description: "x", createdAt: new Date().toISOString(), isSample: false,
      escalationNote: null, services: ["نصب ویندوز و درایورها × ۲"], handoverText: TEXT, handoverNote: "فن یدک", neighbourhood: "ونک", visitChoice: "visit", preferredDate: "شنبه، ۱۲ دی ۱۴۰۵", preferredSlot: "۱۰:۰۰ الی ۱۳:۰۰" }] }];
    show("/dashboard/tech");
    expect(await screen.findByText("مراجعهٔ کارشناس · محله: ونک · شنبه، ۱۲ دی ۱۴۰۵ · ۱۰:۰۰ الی ۱۳:۰۰")).toBeTruthy();
    expect(screen.getByText(/نصب ویندوز و درایورها × ۲/)).toBeTruthy();
  });
});
