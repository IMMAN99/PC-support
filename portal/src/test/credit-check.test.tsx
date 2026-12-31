import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";
import { puzzleResponse } from "./hcPuzzle";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
let credit: { available: number; freeUrgent: boolean; paying: boolean } | null;
let post: [number, unknown];
let quote: Record<string, unknown>, type: string, payments: unknown[];
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];
let time: number;
let never: boolean;

beforeEach(() => {
  credit = { available: 20, freeUrgent: false, paying: false }; post = [201, { code: "PC-1" }]; calls = []; type = "remote"; payments = []; time = 0; never = false;
  vi.spyOn(performance, "now").mockImplementation(() => time);
  sessionStorage.clear();
  quote = { id: "q1", kind: "job", status: "sent", listCredits: 30, offPercent: 0, credits: 30, reason: null, quantity: 1, priceItemId: "p1", byCustomer: false, toldAt: null, priceItemName: "نصب ویندوز", payMethod: null, tomanValue: null, doneAt: null,
    chargedAt: null, refundedAt: null, createdAt: "2026-12-17T08:00:00Z", dispute: null };
  globalThis.fetch = vi.fn(async (u: string, init?: RequestInit) => {
    const url = String(u), method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url === "/api/human-check") return puzzleResponse();
    calls.push({ method, url, body });
    if (never && url === "/api/customer/credit-check") return new Promise<Response>(() => {});
    const [status, out]: [number, unknown] =
      url === "/api/me" ? [200, CUSTOMER]
      : url === "/api/presence" ? [200, { online: 1, freeNow: 1, urgentFeeCredits: 30, urgentMinutes: 15, visitFeeCredits: 50, creditToman: 7000 }]
      : url === "/api/customer/me" ? [200, { name: "سارا", phone: "09120000000", contactMethod: "phone", address: null, devices: [] }]
      : url === "/api/customer/plan" ? [200, { active: null, paidAhead: [], plans: { home: { credits: 300, off: 5, devices: 2, priceToman: 1995000 }, office: { credits: 900, off: 10, devices: 10, priceToman: 5670000 } } }]
      : url === "/api/customer/credit-check" ? (credit ? [200, credit] : [500, {}])
      : url === "/api/customer/credits" ? [200, { creditToman: 7000, confirmHours: 48, inProcess: [], available: 20, cashable: 0, held: 0, history: [], payments, cashouts: [] }]
      : method === "POST" ? post
      : url === "/api/customer/requests/PC-1" ? [200, { code: "PC-1", type, status: "in_progress", category: "x", description: "x", os: null, tool: null, contactMethod: null, preferredDate: null, preferredSlot: null,
          visitChoice: null, address: null, publicNote: null, appointment: null, createdAt: "2026-12-17T07:00:00Z", events: [], money: { quotes: [quote], confirmHours: 48, disputeHours: 48, creditToman: 7000, welcome: { percent: 0, left: 0 } } }]
      : [404, {}];
    return new Response(JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
afterEach(() => vi.restoreAllMocks());
const show = (p: string) => render(<SessionProvider><MemoryRouter initialEntries={[p]}><App /></MemoryRouter></SessionProvider>);
const asked = () => calls.filter((c) => c.url === "/api/customer/credit-check").length;
const posts = () => calls.filter((c) => c.method === "POST");
const comeBack = async (ms: number) => { await act(async () => {}); /* the page listens only after its effects ran */ time += ms; await act(async () => { window.dispatchEvent(new Event("focus")); }); };
const urgent = async () => { show("/dashboard/my/new"); fireEvent.click(await screen.findByRole("checkbox", { name: /درخواست فوری/ })); };
const visit = async () => { show("/dashboard/my/new?type=onsite"); fireEvent.click(await screen.findByRole("radio", { name: "کارشناس پیش من بیاید" })); };
const send = () => screen.getByRole("button", { name: "ثبت درخواست" }) as HTMLButtonElement;
const fillRemote = () => fireEvent.click(screen.getByRole("checkbox", { name: /اجازه می‌دهم/ }));

describe("credit check: a new request", () => {
  it("a home visit with too little credit says what is missing, offers buying and the office", async () => {
    await visit();
    expect(await screen.findByText("۵۰ اعتبار لازم است. تو ۲۰ داری و ۳۰ کم داری.")).toBeTruthy();
    const buy = screen.getAllByRole("link", { name: /خرید اعتبار/ });
    expect(buy[0].closest("[role=status]")).toBeTruthy();
    expect(buy.map((a) => [a.getAttribute("href"), a.getAttribute("target")])).toEqual([["/dashboard/my/credits?need=30", "_blank"]]);
    await waitFor(() => expect(send().disabled).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "دستگاه را به دفتر می‌آورم" }));
    expect((screen.getByRole("radio", { name: "دستگاه را به دفتر می‌آورم" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText(/کم داری/)).toBeNull();
  });
  it("enough credit says so and sending works", async () => {
    credit!.available = 80;
    await urgent(); fillRemote();
    expect(await screen.findByText("اعتبار تو ۸۰ است؛ کافی است.")).toBeTruthy();
    fireEvent.click(send());
    await waitFor(() => expect(posts()[0]?.body?.urgent).toBe(true));
  });
  it("coming back from the buy page asks again, at most once in 3 seconds, and turns the button on", async () => {
    credit!.available = 10;
    await urgent(); fillRemote();
    await screen.findByText(/۲۰ کم داری/);
    await waitFor(() => expect(send().disabled).toBe(true));
    await comeBack(1000); expect(asked()).toBe(1);
    await comeBack(3000); await waitFor(() => expect(asked()).toBe(2));
    credit!.available = 70;
    await comeBack(3000);
    await screen.findByText("اعتبار تو ۷۰ است؛ کافی است.");
    await waitFor(() => expect(send().disabled).toBe(false));
  });
  it("without urgent: the tick goes away and nothing is sent by itself", async () => {
    await urgent(); fillRemote();
    fireEvent.click(await screen.findByRole("button", { name: "بدون فوری ادامه می‌دهم" }));
    expect((screen.getByRole("checkbox", { name: /درخواست فوری/ }) as HTMLInputElement).checked).toBe(false);
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: /درخواست فوری/ }));
    expect(posts().length).toBe(0);
  });
  it("a subscriber's free urgent request needs no credit", async () => {
    credit = { available: 0, freeUrgent: true, paying: false };
    await urgent(); fillRemote();
    expect(await screen.findByText("این درخواست فوری با اشتراک تو رایگان است.")).toBeTruthy();
    expect(send().disabled).toBe(false);
  });
  it("a free urgent month says nothing about a home visit", async () => {
    credit = { available: 0, freeUrgent: true, paying: false };
    await visit();
    expect(await screen.findByText(/۵۰ کم داری/)).toBeTruthy();
  });
  it("a payment still being checked is said, so nobody pays twice", async () => {
    credit!.paying = true;
    await visit();
    expect(await screen.findByText(/یک پرداخت تو هنوز در حال بررسی است/)).toBeTruthy();
  });
  it("a check that fails never stops the customer", async () => {
    credit = null;
    await urgent(); fillRemote();
    await waitFor(() => expect(asked()).toBe(1));
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(screen.queryByText(/داریم اعتبارت را می‌بینیم/)).toBeNull();
  });
  it("an office visit and a normal remote request ask nothing", async () => {
    show("/dashboard/my/new?type=onsite");
    await screen.findByRole("radio", { name: "کارشناس پیش من بیاید" });
    fireEvent.click(screen.getByRole("radio", { name: "ریموت" }));
    expect(asked()).toBe(0);
  });
  it("refused at sending: asks again and shows the fresh numbers instead of the error", async () => {
    credit!.available = 40; post = [409, { message: "NOT_ENOUGH_CREDITS" }];
    await urgent(); fillRemote();
    await screen.findByText(/کافی است/);
    credit!.available = 5;
    fireEvent.click(send());
    expect(await screen.findByText(/۲۵ کم داری/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("اعتبارت کافی نیست. اول از «اعتبار من» اعتبار بخر.")).toBeNull());
  });
});

describe("credit check: after a refusal, and when the check fails", () => {
  const REFUSED = "اعتبارت کافی نیست. اول از «اعتبار من» اعتبار بخر.";
  const refused = async () => {
    credit!.available = 40; post = [409, { message: "NOT_ENOUGH_CREDITS" }];
    await urgent(); fillRemote();
    await screen.findByText(/کافی است/);
    credit!.available = 5;
    fireEvent.click(send());
    await screen.findByText(/۲۵ کم داری/);
  };
  it("after buying, the old refusal is gone", async () => {
    await refused();
    credit!.available = 60;
    await comeBack(3000);
    await screen.findByText("اعتبار تو ۶۰ است؛ کافی است.");
    expect(screen.queryByText(REFUSED)).toBeNull();
    await waitFor(() => expect(send().disabled).toBe(false));
  });
  it("after choosing without urgent, the old refusal is gone", async () => {
    await refused();
    fireEvent.click(screen.getByRole("button", { name: "بدون فوری ادامه می‌دهم" }));
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(screen.queryByText(REFUSED)).toBeNull();
  });
  it("«دوباره ببین» asks at once; an answer that never comes lets the customer go on", async () => {
    await urgent(); fillRemote();
    fireEvent.click(await screen.findByRole("button", { name: "دوباره ببین" }));
    await waitFor(() => expect(asked()).toBe(2));
    await screen.findByText(/۱۰ کم داری/);
    credit = null;
    fireEvent.click(screen.getByRole("button", { name: "دوباره ببین" }));
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(screen.queryByText(/کم داری/)).toBeNull();
  });
  it("no answer in 5 seconds: the waiting line goes away", async () => {
    never = true;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await urgent();
      await screen.findByText(/داریم اعتبارت را می‌بینیم/);
      await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
      expect(screen.queryByText(/داریم اعتبارت را می‌بینیم/)).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it("refused while the check doesn't work: the refusal and a buy link", async () => {
    credit = null; post = [409, { message: "NOT_ENOUGH_CREDITS" }];
    await urgent(); fillRemote();
    await waitFor(() => expect(screen.queryByText(/داریم اعتبارت را می‌بینیم/)).toBeNull());
    fireEvent.click(send());
    expect(await screen.findByText(REFUSED)).toBeTruthy();
    expect(screen.getByRole("link", { name: "خرید اعتبار" }).getAttribute("href")).toBe("/dashboard/my/credits?need=1");
  });
});

describe("credit check: accepting a price", () => {
  it("too little credit is said beside the price, before pressing", async () => {
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByText("۳۰ اعتبار لازم است. تو ۲۰ داری و ۱۰ کم داری.")).toBeTruthy();
    await waitFor(() => expect((screen.getByRole("button", { name: "قبول و نگه‌داشتن اعتبار" }) as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByRole("button", { name: "رد" }) as HTMLButtonElement).disabled).toBe(false);
    credit!.available = 50;
    await comeBack(3000);
    await waitFor(() => expect((screen.getByRole("button", { name: "قبول و نگه‌داشتن اعتبار" }) as HTMLButtonElement).disabled).toBe(false));
  });
  it("on site, paying the technician directly stays open", async () => {
    type = "onsite";
    show("/dashboard/my/requests/PC-1");
    await screen.findByText(/۱۰ کم داری/);
    await waitFor(() => expect((screen.getByRole("button", { name: "پرداخت با اعتبار" }) as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByRole("button", { name: "پرداخت مستقیم به کارشناس" }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("a price already accepted asks nothing", async () => {
    quote.status = "accepted";
    show("/dashboard/my/requests/PC-1");
    await screen.findByText("نصب ویندوز");
    expect(asked()).toBe(0);
  });
});

describe("credit check: the buy page", () => {
  it.each([["45", "45"], ["12", "30"], ["9000", "3000"], ["x", ""]])("need=%s fills in %s", async (need, value) => {
    show(`/dashboard/my/credits?need=${need}`);
    expect(((await screen.findByLabelText(/مقدار دلخواه/)) as HTMLInputElement).value).toBe(value);
  });
  it("after paying it sends the customer back to the page that waits", async () => {
    const first = show("/dashboard/my/credits?need=30"); await screen.findByLabelText(/مقدار دلخواه/); first.unmount();
    payments = [{ id: "p1", credits: 30, amountToman: 210000, status: "paid", createdAt: "2026-12-16T08:00:00Z" }];
    show("/dashboard/my/credits?payment=p1");
    expect(await screen.findByText(/به صفحه‌ای که باز گذاشتی برگرد/)).toBeTruthy();
  });
  it("a later purchase of its own in the same tab says nothing about another page", async () => {
    sessionStorage.setItem("pp-credit-needed", "1");
    show("/dashboard/my/credits");
    await screen.findByLabelText(/مقدار دلخواه/);
    expect(sessionStorage.getItem("pp-credit-needed")).toBeNull();
  });
  it("a purchase of its own says nothing about another page", async () => {
    payments = [{ id: "p1", credits: 30, amountToman: 210000, status: "paid", createdAt: "2026-12-16T08:00:00Z" }];
    show("/dashboard/my/credits?payment=p1");
    await screen.findByText(/پرداخت انجام شد/);
    expect(screen.queryByText(/به صفحه‌ای که باز گذاشتی برگرد/)).toBeNull();
  });
});
