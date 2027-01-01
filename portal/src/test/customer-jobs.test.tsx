import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];

const QUOTE = (over: Record<string, unknown> = {}) => ({ id: "q1", kind: "job", status: "sent", listCredits: 30, offPercent: 0, credits: 30, reason: null, quantity: 1, priceItemId: "p1", byCustomer: false, toldAt: null,
  priceItemName: "نصب یا راه‌اندازی یک نرم‌افزار", payMethod: null, tomanValue: null, doneAt: null, chargedAt: null, refundedAt: null, createdAt: "2026-12-17T08:00:00Z", dispute: null, ...over });
let WELCOME = { percent: 50, left: 60 };
const NONE = { percent: 0, left: 0 };
const ACCEPT = "POST /api/customer/requests/PC-1/services/accept";
const DETAIL = (quotes: unknown[], over: Record<string, unknown> = {}) => ({ code: "PC-1", type: "remote", status: "in_progress", category: "نرم‌افزار", description: "نصب",
  os: null, tool: null, contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: null, address: null, publicNote: null, appointment: null,
  createdAt: "2026-12-17T07:00:00Z", events: [], money: { quotes, confirmHours: 48, disputeHours: 48, creditToman: 7000, welcome: WELCOME }, ...over });

beforeEach(() => {
  calls = []; WELCOME = { percent: 50, left: 60 };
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
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByText("نصب یا راه‌اندازی یک نرم‌افزار")).toBeTruthy();
    expect(screen.getByText("۵۰٪ تخفیف اولین درخواست، تا ۶۰ اعتبار: ۱۵ اعتبار کمتر")).toBeTruthy();
    expect(screen.getByRole("button", { name: "قبول و نگه‌داشتن اعتبار" })).toBeTruthy();
    expect(screen.getByText("۱۵ اعتبار")).toBeTruthy();
    expect(screen.getByText("هیچ‌وقت مستقیم به کارشناس پول نده؛ همهٔ پرداخت‌ها از طریق سایت است.")).toBeTruthy();
  });
  it("an on-site quote offers direct pay with its Toman amount", async () => {
    WELCOME = NONE;
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ priceItemName: "نصب ویندوز و درایورها", listCredits: 90, offPercent: 0, credits: 90 })], { type: "onsite" })];
    routes[ACCEPT] = () => [200, { ids: ["q1"], status: "accepted" }];
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByText(/۶۳۰٬۰۰۰ تومان/)).toBeTruthy();
    expect(screen.getByText("برای کار حضوری می‌توانی مستقیم به کارشناس پرداخت کنی؛ فقط همان مبلغی را بده که اینجا نوشته شده.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "پرداخت مستقیم به کارشناس" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/accept"))?.body).toEqual({ ids: ["q1"], pay: "direct", credits: 90, amountToman: 630_000 }));
  });
  it("accept posts and shows held", async () => {
    let accepted = false;
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE(accepted ? { status: "accepted", payMethod: "credits" } : {})])];
    routes[ACCEPT] = () => { accepted = true; return [200, { ids: ["q1"], status: "accepted" }]; };
    show("/dashboard/my/requests/PC-1");
    fireEvent.click(await screen.findByRole("button", { name: "قبول و نگه‌داشتن اعتبار" }));
    expect(await screen.findByText(/اعتبار نگه داشته شد/)).toBeTruthy();
    expect(calls.find((c) => c.url.endsWith("/accept"))?.body).toEqual({ ids: ["q1"], pay: "credits", credits: 15 });
  });
  it("not enough credit links to buying", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE()])];
    routes[ACCEPT] = () => [409, { message: "NOT_ENOUGH_CREDITS" }];
    show("/dashboard/my/requests/PC-1");
    fireEvent.click(await screen.findByRole("button", { name: "قبول و نگه‌داشتن اعتبار" }));
    expect(await screen.findByText("اعتبارت کافی نیست. اول از «اعتبار من» اعتبار بخر.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "خرید اعتبار" }).getAttribute("href")).toBe("/dashboard/my/credits?need=1");
  });
  it("done shows confirm and dispute; dispute sends the reason", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "done", payMethod: "credits", doneAt: new Date().toISOString(), toldAt: new Date().toISOString() })], { status: "resolved" })];
    routes["POST /api/customer/requests/PC-1/quotes/q1/dispute"] = () => [201, { id: "d1", status: "open" }];
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByRole("button", { name: /^تأیید/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^اعتراض/ }));
    fireEvent.change(screen.getByLabelText("دلیل اعتراض"), { target: { value: "مشکل هنوز هست" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت اعتراض" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/dispute"))?.body).toEqual({ reason: "مشکل هنوز هست" }));
  });
  it("not fixed offers an in-person booking", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "not_fixed" })])];
    show("/dashboard/my/requests/PC-1");
    expect((await screen.findByRole("link", { name: "رزرو نوبت حضوری" })).getAttribute("href")).toBe("/dashboard/my/new?type=onsite");
  });
  it("a direct-paid job marked not fixed can still be disputed", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "not_fixed", payMethod: "direct", listCredits: 90, offPercent: 0, credits: 90 })], { type: "onsite" })];
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByRole("button", { name: /^اعتراض/ })).toBeTruthy();
  });
  it("credits page shows credits held for jobs", async () => {
    routes["GET /api/customer/credits"] = () => [200, { creditToman: 7000, confirmHours: 48, inProcess: [], available: 70, cashable: 0, held: 0, heldForJobs: 25, history: [{ at: "2026-12-17T08:00:00Z", change: -25, reason: "job_hold", note: null }], payments: [], cashouts: [] }];
    show("/dashboard/my/credits");
    expect(await screen.findByText("در جریان")).toBeTruthy();
    expect(screen.getByText("۲۵")).toBeTruthy();
    expect(screen.getByText("نگه‌داشته برای کار")).toBeTruthy();
  });
});

describe("credits in process and a changed price", () => {
  const CREDITS = (over: Record<string, unknown> = {}) => ({ available: 80, cashable: 0, held: 0, heldForJobs: 0, creditToman: 8000, confirmHours: 48, inProcess: [], history: [], payments: [], cashouts: [], ...over });
  const ROW = (over: Record<string, unknown>) => ({ code: "PC-7K2MQA", kind: "job", title: "نصب آفیس", credits: 30, status: "accepted", doneAt: null, toldAt: null, quantity: 1, disputed: false, ...over });
  it("each line says what it waits for and opens its request", async () => {
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ heldForJobs: 175, inProcess: [ROW({ status: "done", doneAt: new Date(Date.now() - 7 * 3_600_000 + 60_000).toISOString(), toldAt: new Date(Date.now() - 7 * 3_600_000 + 60_000).toISOString() }), ROW({ code: "PC-2", title: "شبکه", credits: 40 }),
      ROW({ code: "PC-3", title: "فایل", credits: 25, status: "done", doneAt: new Date().toISOString(), toldAt: new Date().toISOString(), disputed: true }), ROW({ code: "PC-9XW3TR", kind: "visit_fee", title: null, credits: 50 }), ROW({ code: "PC-5", kind: "urgent_fee", title: null })] })];
    show("/dashboard/my/credits");
    expect(await screen.findByRole("heading", { name: "در جریان" })).toBeTruthy();
    const rows = [...document.querySelectorAll<HTMLAnchorElement>(".process-row")];
    expect(rows.map((r) => r.getAttribute("href"))).toEqual(["PC-7K2MQA", "PC-2", "PC-3", "PC-9XW3TR", "PC-5"].map((x) => `/dashboard/my/requests/${x}`));
    const says = ["نصب آفیس · PC-7K2MQA۳۰ اعتبارتمام شد؛ منتظر تأیید تو (۴۲ ساعت مانده)", "شبکه · PC-2۴۰ اعتبارکار در حال انجام است", "فایل · PC-3۲۵ اعتباراعتراض در حال بررسی است",
      "هزینهٔ آمدن کارشناس · PC-9XW3TR۵۰ اعتبارنگه داشته شده تا آمدن کارشناس", "هزینهٔ فوری · PC-5۳۰ اعتبارنگه داشته شده تا قبول کارشناس"];
    expect(rows.map((r) => r.textContent)).toEqual(says);
  });
  it("nothing in process: no section", async () => {
    routes["GET /api/customer/credits"] = () => [200, CREDITS()];
    show("/dashboard/my/credits");
    await screen.findByText(/هر اعتبار ۸٬۰۰۰ تومان/);
    expect(screen.queryByText("در جریان")).toBeNull();
  });
  it("the price changed while the page was open: the new amount shows, and only the second press sends it", async () => {
    let toman = 7000;
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ creditToman: toman })];
    routes["POST /api/customer/payments"] = () => { toman = 8000; return [409, { message: "PRICE_CHANGED:480000" }]; };
    show("/dashboard/my/credits");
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
    WELCOME = NONE;
    let toman = 7000;
    routes["GET /api/customer/requests/PC-1"] = () => { const d = DETAIL([QUOTE({ offPercent: 0, credits: 30 })], { type: "onsite" }); return [200, { ...d, money: { ...d.money, creditToman: toman } }]; };
    routes[ACCEPT] = () => { toman = 8000; return [409, { message: "PRICE_CHANGED:240000" }]; };
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByText("۳۰ اعتبار (۲۱۰٬۰۰۰ تومان)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "پرداخت مستقیم به کارشناس" }));
    expect(await screen.findByText("۳۰ اعتبار (۲۴۰٬۰۰۰ تومان)")).toBeTruthy();
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ ids: ["q1"], pay: "direct", credits: 30, amountToman: 210_000 });
  });
});

describe("several services on one request", () => {
  const Q = (id: string, name: string, listCredits: number, over: Record<string, unknown> = {}) => QUOTE({ id, priceItemId: id, priceItemName: name, listCredits, credits: listCredits, ...over });
  const THREE = [Q("a", "ویندوز", 90), Q("b", "آفیس", 30, { quantity: 1, reason: "برای کارت لازم است" }), Q("c", "شبکه", 45)];
  const sent = () => calls.filter((c) => c.url.includes("/services/")).map((c) => [c.url.split("/").pop(), c.body]);
  const total = () => screen.getByText(/جمع انتخاب‌شده‌ها/).textContent;
  it("the total and the discount follow the ticks; some or all are accepted, the ticked ones are refused", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL(THREE)];
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByRole("button", { name: "قبول همه" })).toBeTruthy();
    expect(total()).toBe("جمع انتخاب‌شده‌ها: ۱۰۵ اعتبار");   // 165 − 60
    expect(screen.getByText("برای کارت لازم است")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "ویندوز" }));
    expect(total()).toBe("جمع انتخاب‌شده‌ها: ۳۸ اعتبار");    // 30 − 15 + 45 − 22
    fireEvent.click(screen.getByRole("button", { name: "قبول انتخاب‌شده‌ها" }));
    await waitFor(() => expect(sent()).toEqual([["accept", { ids: ["b", "c"], pay: "credits", credits: 38 }]]));
    await waitFor(() => expect(total()).toBe("جمع انتخاب‌شده‌ها: ۱۰۵ اعتبار"));
    for (const name of ["آفیس", "شبکه"]) fireEvent.click(screen.getByRole("checkbox", { name }));
    fireEvent.click(screen.getByRole("button", { name: "رد" }));
    await waitFor(() => expect(sent()[1]).toEqual(["refuse", { ids: ["a"] }]));
  });
  it("nothing ticked: nothing to press", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL(THREE.slice(0, 2))];
    show("/dashboard/my/requests/PC-1");
    for (const name of ["ویندوز", "آفیس"]) fireEvent.click(await screen.findByRole("checkbox", { name }));
    for (const name of ["قبول انتخاب‌شده‌ها", "رد"]) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled, name).toBe(true);
  });
  it("the discount was used elsewhere meanwhile: the new total shows and waits for a second press", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL(THREE)];
    routes[ACCEPT] = () => { WELCOME = NONE; return [409, { message: "TOTAL_CHANGED:165" }]; };
    show("/dashboard/my/requests/PC-1");
    fireEvent.click(await screen.findByRole("button", { name: "قبول همه" }));
    expect((await screen.findByRole("alert")).textContent).toContain("جمع عوض شد و حالا ۱۶۵ اعتبار است. اگر موافقی، دوباره بزن.");
    await waitFor(() => expect(total()).toBe("جمع انتخاب‌شده‌ها: ۱۶۵ اعتبار"));
    expect(sent().length).toBe(1);
  });
  it("finished long ago but not told yet: the customer can still object", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([Q("a", "ویندوز", 90, { status: "done", payMethod: "credits", doneAt: "2026-12-01T08:00:00Z" })])];
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByRole("button", { name: "اعتراض: ویندوز" })).toBeTruthy();
  });
  it("finished services: confirm one or all, object to one; one with an objection is left out", async () => {
    const at = new Date().toISOString(), done = { status: "done", payMethod: "credits", doneAt: at, toldAt: at };
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([Q("a", "ویندوز", 90, done), Q("b", "آفیس", 30, { ...done, toldAt: null, quantity: 2 }), Q("c", "شبکه", 45, { ...done, dispute: "open" }), Q("d", "ایمیل", 30, { status: "accepted", payMethod: "credits" })])];
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByText("این خدمت تمام شد. اگر راضی هستی تأیید کن؛ وگرنه تا ۴۸ ساعت دیگر خودکار تأیید می‌شود.")).toBeTruthy();
    expect(screen.getByText("این خدمت تمام شد. اگر راضی هستی تأیید کن.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "تأیید: آفیس × ۲" }));
    await waitFor(() => expect(sent()).toEqual([["confirm", { ids: ["b"] }]]));
    fireEvent.click(screen.getByRole("button", { name: "تأیید همه" }));
    await waitFor(() => expect(sent()[1]).toEqual(["confirm", { ids: ["a", "b"] }]));
    expect(screen.queryByRole("button", { name: "تأیید: شبکه" })).toBeNull();
  });
});

describe("the customer adds a service while the job runs", () => {
  const LIST = { creditToman: 7000, services: [
    { id: "net", group: "network", name: "اینترنت", about: null, credits: 45, place: "any" }, { id: "win", group: "windows", name: "نصب ویندوز", about: null, credits: 90, place: "in_person" },
    { id: "p1", group: "software", name: "نرم‌افزار", about: null, credits: 30, place: "any" }] };
  const ADD = "POST /api/customer/requests/PC-1/services";
  beforeEach(() => { routes["GET /api/services"] = () => [200, LIST]; });
  const open = async () => fireEvent.click(await screen.findByRole("button", { name: "اضافه کردن خدمت" }));
  it("only what suits the request and isn't open; the price with the discount is shown and sent", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "accepted", payMethod: "credits" })])];
    show("/dashboard/my/requests/PC-1");
    await open();
    expect(await screen.findByRole("option", { name: "اینترنت · ۴۵ اعتبار" })).toBeTruthy();
    for (const name of [/نصب ویندوز/, /نرم‌افزار/]) expect(screen.queryByRole("option", { name })).toBeNull();
    fireEvent.change(screen.getByLabelText("خدمت"), { target: { value: "net" } });
    fireEvent.change(screen.getByLabelText("تعداد: اینترنت"), { target: { value: "2" } });
    expect(screen.getByText("با قبول کارشناس، ۴۵ اعتبار نگه داشته می‌شود.")).toBeTruthy(); // 90 − 45
    fireEvent.click(screen.getByRole("button", { name: "اضافه کردن" }));
    await waitFor(() => expect(calls.find((c) => `${c.method} ${c.url}` === ADD)?.body).toEqual({ id: "net", count: 2, credits: 45 }));
    expect(await screen.findByRole("button", { name: "اضافه کردن خدمت" })).toBeTruthy(); // closed again
  });
  it("the price changed meanwhile: the new amount shows here too, and the next press sends it", async () => {
    let price = 45;
    WELCOME = NONE;
    routes["GET /api/services"] = () => [200, { ...LIST, services: LIST.services.map((s) => (s.id === "net" ? { ...s, credits: price } : s)) }];
    routes[ADD] = (b) => (b!.credits === price ? [201, {}] : [409, { message: `TOTAL_CHANGED:${price}` }]);
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([])];
    show("/dashboard/my/requests/PC-1");
    await open();
    await screen.findByRole("option", { name: "اینترنت · ۴۵ اعتبار" });
    fireEvent.change(screen.getByLabelText("خدمت"), { target: { value: "net" } });
    price = 60;
    fireEvent.click(screen.getByRole("button", { name: "اضافه کردن" }));
    expect(await screen.findByText("با قبول کارشناس، ۶۰ اعتبار نگه داشته می‌شود.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "اضافه کردن" }));
    await waitFor(() => expect(calls.filter((c) => `${c.method} ${c.url}` === ADD).map((c) => c.body!.credits)).toEqual([45, 60]));
    expect(await screen.findByRole("button", { name: "اضافه کردن خدمت" })).toBeTruthy();
  });
  it("too little credit is said at once; adding stays possible; it can be left", async () => {
    routes["GET /api/customer/credit-check"] = () => [200, { available: 5, freeUrgent: false, paying: false }];
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([])];
    show("/dashboard/my/requests/PC-1");
    await open();
    await screen.findByRole("option", { name: "اینترنت · ۴۵ اعتبار" });
    fireEvent.change(screen.getByLabelText("خدمت"), { target: { value: "net" } });
    expect(await screen.findByText("۲۳ اعتبار لازم است. تو ۵ داری و ۱۸ کم داری.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "اضافه کردن" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "انصراف" }));
    expect(screen.queryByLabelText("خدمت")).toBeNull();
  });
  it("one that waits for the technician can be taken back; nothing to add before the job starts or after it", async () => {
    routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "asked", byCustomer: true })])];
    const page = show("/dashboard/my/requests/PC-1");
    fireEvent.click(await screen.findByRole("button", { name: /^حذف: / }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/services/remove"))?.body).toEqual({ ids: ["q1"] }));
    page.unmount();
    for (const status of ["new", "resolved"]) {
      routes["GET /api/customer/requests/PC-1"] = () => [200, DETAIL([QUOTE({ status: "declined" })], { status })];
      const p = show("/dashboard/my/requests/PC-1");
      expect(await screen.findByText("این قیمت را رد کردی.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "اضافه کردن خدمت" })).toBeNull();
      p.unmount();
    }
  });
});

describe("a price comes while the customer is away or on the page", () => {
  const URL = "/api/customer/requests/PC-1", asked = () => calls.filter((c) => c.url.startsWith(URL)).map((c) => c.url);
  let hidden = false;
  beforeEach(() => { hidden = false; vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("an open page shows it by itself and says so; a hidden tab doesn't ask, and asks at once when it is back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[`GET ${URL}`] = () => [200, DETAIL([])];
    show("/dashboard/my/requests/PC-1");
    await screen.findByText("نصب");
    routes[`GET ${URL}`] = () => [200, DETAIL([QUOTE()])];
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.getByRole("button", { name: "قبول و نگه‌داشتن اعتبار" })).toBeTruthy();
    expect(screen.getByText("۱ قیمت منتظر جواب توست.").getAttribute("role")).toBe("status");
    hidden = true;
    const n = asked().length;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(asked().length).toBe(n);
    hidden = false;
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(0); });
    expect(asked().length).toBe(n + 1);
  });

  it("opened in a tab behind, it says that nobody is looking", async () => {
    hidden = true;
    show("/dashboard/my/requests/PC-1");
    await waitFor(() => expect(asked()).toEqual([`${URL}?hidden=1`]));
  });

  it("an answer that was on its way before the customer pressed doesn't bring the old price back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[`GET ${URL}`] = () => [200, DETAIL([QUOTE()])];
    routes["POST /api/customer/requests/PC-1/services/refuse"] = () => [200, {}];
    show("/dashboard/my/requests/PC-1");
    await screen.findByRole("button", { name: "رد" });
    const real = globalThis.fetch; let late = () => {};
    globalThis.fetch = vi.fn((u: string, i?: RequestInit) => (u === URL ? new Promise<Response>((ok) => { late = () => ok(new Response(JSON.stringify(DETAIL([QUOTE()])), { status: 200 })); }) : real(u, i))) as unknown as typeof fetch;
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    globalThis.fetch = real;
    routes[`GET ${URL}`] = () => [200, DETAIL([QUOTE({ status: "declined" })])];
    fireEvent.click(screen.getByRole("button", { name: "رد" }));
    await screen.findByText("این قیمت را رد کردی.");
    await act(async () => { late(); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("این قیمت را رد کردی.")).toBeTruthy();
  });

  it("a second price that comes by itself, or one with another amount, waits for its own tick; the button keeps its meaning", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    WELCOME = NONE;
    const a = QUOTE({ id: "a", priceItemName: "ویندوز" }), b = QUOTE({ id: "b", priceItemName: "آفیس", listCredits: 500 });
    const refresh = async (quotes: unknown[]) => { routes[`GET ${URL}`] = () => [200, DETAIL(quotes)]; await act(() => vi.advanceTimersByTimeAsync(15_000)); };
    const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement, accept = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
    routes[`GET ${URL}`] = () => [200, DETAIL([a])];
    show("/dashboard/my/requests/PC-1");
    await screen.findByRole("button", { name: "قبول و نگه‌داشتن اعتبار" });
    await refresh([a, b]);
    expect([box("ویندوز").checked, box("آفیس").checked]).toEqual([true, false]);
    fireEvent.click(accept("قبول انتخاب‌شده‌ها"));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([{ ids: ["a"], pay: "credits", credits: 30 }]));
    await refresh([b]);   // alone now, and still not chosen
    expect(box("آفیس").checked).toBe(false);
    expect(accept("قبول و نگه‌داشتن اعتبار").disabled).toBe(true);
    fireEvent.click(box("آفیس"));
    expect(accept("قبول و نگه‌داشتن اعتبار").disabled).toBe(false);
    await refresh([{ ...b, listCredits: 600 }]);
    expect(box("آفیس").checked).toBe(false);
    await refresh([]); await refresh([a]);   // nothing was on the screen: ready to accept, as on opening
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(accept("قبول و نگه‌داشتن اعتبار").disabled).toBe(false);
  });

  it("on a line slower than the refresh the price still appears, and questions don't pile up", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes[`GET ${URL}`] = () => [200, DETAIL([])];
    show("/dashboard/my/requests/PC-1");
    await screen.findByText("نصب");
    const real = globalThis.fetch; let open = 0, most = 0;
    globalThis.fetch = vi.fn((u: string, i?: RequestInit) => { if (u !== URL) return real(u, i); most = Math.max(most, ++open);
      return new Promise<Response>((ok) => setTimeout(() => { open--; ok(new Response(JSON.stringify(DETAIL([QUOTE()])), { status: 200 })); }, 16_000)); }) as unknown as typeof fetch;
    await act(() => vi.advanceTimersByTimeAsync(32_000));
    expect(screen.getByRole("button", { name: "قبول و نگه‌داشتن اعتبار" })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(most).toBe(1);
  });

  it("the list and the menu count it as waiting for the customer", async () => {
    const row = { type: "remote", category: "نرم‌افزار", createdAt: "2026-12-17T07:00:00Z", hasTime: false };
    routes["GET /api/customer/requests"] = () => [200, [{ ...row, code: "PC-1", status: "in_progress", priceWaiting: true }, { ...row, code: "PC-2", status: "in_progress", priceWaiting: false }]];
    show("/dashboard/my");
    expect(await screen.findByText("یک درخواست منتظر جواب توست.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "منتظر جواب تو ۱" })).toBeTruthy();
    expect(screen.getByText("قیمت آماده است؛ درخواست را باز کن و جواب بده.")).toBeTruthy();
    expect((await screen.findAllByRole("link", { name: /^درخواست‌های من ?\(۱ مورد تازه\)$/ })).length).toBeGreaterThan(0);
  });
});
