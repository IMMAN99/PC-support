import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { errorText } from "../fa";
import { SessionProvider } from "../session";

type H = (body: Record<string, unknown> | undefined) => [number, unknown?];
let routes: Record<string, H>, calls: { method: string; url: string; body?: Record<string, unknown> }[], me: object, actions: string[];
const assign = vi.fn();
const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
const STAFF = { id: "me1", email: "f@example.test", name: "رشد", role: "admin", isSenior: false, twoFactorEnabled: true };
const CREDITS = (over: object = {}) => ({ creditToman: 7000, confirmHours: 48, inProcess: [], available: 0, cashable: 0, held: 0, history: [], payments: [], cashouts: [], ...over });
const OFFER = { code: "NOWRUZ", percent: 20, maxGift: 50, minCredits: 60 };
beforeEach(() => {
  calls = []; me = CUSTOMER; actions = []; sessionStorage.clear(); assign.mockClear();
  routes = { "GET /api/customer/credits": () => [200, CREDITS()], "POST /api/customer/codes/check": () => [200, OFFER], "POST /api/customer/payments": () => [201, { redirectUrl: "https://pay.example.test/1" }] };
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, assign } });
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined, u = String(url);
    calls.push({ method, url: u, body });
    if (u === "/api/me") return new Response(JSON.stringify(me));
    if (u === "/api/me/permissions") return new Response(JSON.stringify({ admin: false, jobs: [], actions }));
    const [status, out] = routes[`${method} ${u}`]?.(body) ?? [200, []];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const field = () => screen.findByLabelText<HTMLInputElement>("کد هدیه داری؟");
const packs = () => [...document.querySelectorAll<HTMLElement>(".credit-packs li")];
const paid = () => calls.filter((c) => c.url === "/api/customer/payments").map((c) => c.body);
async function apply(code = "nowruz") {
  fireEvent.change(await field(), { target: { value: code } });
  fireEvent.click(screen.getByRole("button", { name: "ثبت کد" }));
}

describe("the customer's code", () => {
  it("shows the gift beside every pack and the own amount, and buys with it at the same price", async () => {
    show("/dashboard/my/credits"); await apply();
    await waitFor(() => expect(packs()[0]).toHaveTextContent("۱۲ اعتبار هدیه با این کد"));
    expect(packs()[1]).toHaveTextContent("۵۰ اعتبار هدیه با این کد");
    expect(packs()[0]).toHaveTextContent("۴۲۰٬۰۰۰ تومان");
    expect(screen.getByText(/اعتبار هدیه قابل برداشت نیست/)).toBeInTheDocument();
    fireEvent.click(within(packs()[0]).getByRole("button"));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(paid()).toEqual([{ credits: 60, amountToman: 420000, code: "NOWRUZ", giftCredits: 12 }]);
  });
  it("below its smallest purchase: says so, and buys without it", async () => {
    show("/dashboard/my/credits"); await apply();
    const own = screen.getByLabelText(/مقدار دلخواه/);
    fireEvent.change(own, { target: { value: "۵۹" } });
    expect(await screen.findByText("این کد برای خرید ۶۰ اعتبار به بالاست.")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "پرداخت با زرین‌پال" }).at(-1)!);
    await waitFor(() => expect(paid()).toEqual([{ credits: 59, amountToman: 413000 }]));
  });
  it("a typed code nobody pressed «ثبت کد» for is never dropped in silence", async () => {
    routes["POST /api/customer/payments"] = () => [404, { message: "CODE_UNKNOWN" }];
    show("/dashboard/my/credits");
    fireEvent.change(await field(), { target: { value: "WRONG" } });
    fireEvent.click(within(packs()[0]).getByRole("button"));
    expect(await screen.findByText("این کد درست نیست.")).toBeInTheDocument();
    expect(paid()).toEqual([{ credits: 60, amountToman: 420000, code: "WRONG" }]);
    expect((await field()).value).toBe("WRONG");
  });
  it("comes from the link, and is still there after a payment that failed; gone after one that was paid", async () => {
    const a = show("/dashboard/my/credits?code=nowruz");
    await waitFor(() => expect(packs()[0]).toHaveTextContent("۱۲ اعتبار هدیه"));
    a.unmount();
    const row = { id: "p1", credits: 60, amountToman: 420000, status: "failed", createdAt: "2026-12-31T08:00:00Z", giftCredits: 12 };
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ payments: [row] })];
    const b = show("/dashboard/my/credits?payment=p1");
    await waitFor(() => expect(packs()[0]).toHaveTextContent("۱۲ اعتبار هدیه"));
    expect((await field()).value).toBe("NOWRUZ");
    b.unmount();
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ payments: [{ ...row, status: "paid" }], history: [{ at: row.createdAt, change: 12, reason: "purchase", source: "goodwill", note: null }] })];
    show("/dashboard/my/credits?payment=p1");
    expect(await screen.findByText("پرداخت انجام شد؛ ۶۰ اعتبار خریدی و ۱۲ اعتبار هدیه گرفتی.")).toBeInTheDocument();
    expect((await field()).value).toBe("");
    expect(screen.getByText("هدیهٔ کد").closest("li")).toHaveTextContent("+۱۲");
  });
  it("a used code isn't kept for the next visit, nor one that was cleared by hand", async () => {
    routes["POST /api/customer/codes/check"] = () => [409, { message: "CODE_USED" }]; sessionStorage.setItem("pp-gift-code", "NOWRUZ");
    const a = show("/dashboard/my/credits");
    expect(await screen.findByText("این کد را قبلاً استفاده کرده‌ای.")).toBeInTheDocument();
    expect(sessionStorage.getItem("pp-gift-code")).toBeNull();
    a.unmount(); show("/dashboard/my/credits");
    expect((await field()).value).toBe("");
  });
  it("before cashing out: says that the gift goes along, only to somebody who had one", async () => {
    const row = { id: "p1", credits: 60, amountToman: 420000, status: "paid", createdAt: "2026-12-31T08:00:00Z", giftCredits: 12 }, text = /همان سهم از هدیهٔ آن خرید هم برمی‌گردد/;
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ cashable: 60, payments: [row] })];
    const a = show("/dashboard/my/credits");
    expect(await screen.findByText(text)).toBeInTheDocument();
    a.unmount();
    routes["GET /api/customer/credits"] = () => [200, CREDITS({ cashable: 60, payments: [{ ...row, giftCredits: 0 }] })];
    show("/dashboard/my/credits");
    await screen.findByRole("button", { name: "درخواست برداشت" });
    expect(screen.queryByText(text)).toBeNull();
  });
  it("a code can be taken off again", async () => {
    show("/dashboard/my/credits"); await apply();
    fireEvent.click(await screen.findByRole("button", { name: "برداشتن کد" }));
    expect(packs()[0]).not.toHaveTextContent("هدیه");
    fireEvent.click(within(packs()[0]).getByRole("button"));
    await waitFor(() => expect(paid()).toEqual([{ credits: 60, amountToman: 420000 }]));
  });
  it("every refusal has its own text", () => {
    const general = errorText("SOMETHING_NEW"), codes = ["CODE_UNKNOWN", "CODE_OVER", "CODE_USED", "CODE_OPEN", "CODE_MIN:60", "CODE_NOT_FOR_PLANS", "TOO_MANY_TRIES", "GIFT_CHANGED:12", "CODE_TAKEN", "CODE_OVER_LIMIT:22",
      ...["code", "name", "percent", "maxGift", "minCredits", "from", "to", "maxUses"].map((f) => `CODE_INVALID:${f}`)];
    const texts = codes.map((c) => errorText(c));
    expect(new Set([general, ...texts]).size).toBe(codes.length + 1);
    expect(texts[4]).toContain("۶۰");
  });
});

const CODE = (over: object = {}) => ({ id: "k1", code: "NOWRUZ", name: "نوروز ۱۴۰۶", percent: 20, maxGift: 100, minCredits: 60, startsAt: "2027-01-01T20:30:00Z", endsAt: "2027-01-10T20:30:00Z", lastDay: "2027-01-10", maxUses: 50, madeBy: "x", madeByName: "سارا",
  startedByName: null, startedAt: null, stoppedAt: null, state: "waiting", used: 0, left: 50, givenCredits: 0, maxCostToman: 27_300_000, ...over });
describe("«کدها»", () => {
  beforeEach(() => { me = STAFF; routes["GET /api/admin/codes"] = () => [200, [CODE()]]; routes["GET /api/admin/codes/limits"] = () => [200, { maxPercent: 25, costPerCredit: 5460 }]; });
  it("growth makes one: the highest cost while typing, days in the Persian calendar", async () => {
    actions = ["codes.view", "codes.prepare"];
    routes["POST /api/admin/codes"] = () => [201, { id: "k2", code: "NOWRUZ" }];
    show("/dashboard/office/codes");
    await screen.findByRole("heading", { level: 1, name: "کدها" });
    const set = (l: string | RegExp, v: string) => fireEvent.change(screen.getByLabelText(l), { target: { value: v } });
    set("کد (۴ تا ۲۰ حرف انگلیسی و عدد)", "nowruz"); set("نام", "نوروز ۱۴۰۶"); set(/درصد اعتبار بیشتر/, "۲۰"); set(/بیشترین اعتبار هدیه/, "۱۰۰"); set(/کمترین خرید/, "۶۰"); set(/تعداد استفاده/, "۵۰"); set("از روز", "۱۴۰۵/۱۰/۱۲"); set("تا پایان روز", "۱۴۰۵/۱۰/۲۰");
    expect(screen.getByText(/بیشترین هزینه برای شرکت/)).toHaveTextContent("۲۷٬۳۰۰٬۰۰۰ تومان");
    expect(screen.queryByRole("button", { name: "شروع کد" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "ساخت کد" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/admin/codes", body: { code: "nowruz", name: "نوروز ۱۴۰۶", percent: 20, maxGift: 100, minCredits: 60, maxUses: 50, from: "2027-01-02", to: "2027-01-10" } }));
    expect(await screen.findByText(/حالا باید همکار دیگری شروعش کند/)).toBeInTheDocument();
    expect(screen.getByLabelText<HTMLInputElement>("از روز").value).toBe("");   // empty means empty: nothing shown that wouldn't be sent
    set("از روز", "۱۴۰۵/۱۰/۱۲"); set("تا پایان روز", "۱۴۰۵/۱۰/۲۰"); set("تا پایان روز", "۱۴۰۵/۱۰/۳۹");
    expect(screen.getByRole("button", { name: "ساخت کد" })).toBeDisabled();   // never the earlier day behind a wrong one
  });
  it("finance sees the whole offer once more before it starts, and has no form", async () => {
    actions = ["codes.view", "codes.start"];
    show("/dashboard/office/codes");
    fireEvent.click(await screen.findByRole("button", { name: "شروع کد" }));
    const d = await screen.findByRole("alertdialog");
    for (const t of ["NOWRUZ", "از ۱۴۰۵/۱۰/۱۲ تا پایان ۱۴۰۵/۱۰/۲۰", "۲۰٪", "۱۰۰", "۶۰", "۵۰", "۲۷٬۳۰۰٬۰۰۰", "بعد از شروع عوض نمی‌شود"]) expect(d).toHaveTextContent(t);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(within(d).getByRole("button", { name: "شروع کد" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/admin/codes/k1/start")).toBe(true));
    expect(screen.queryByRole("button", { name: "ساخت کد" })).toBeNull();
  });
  it("the maker can't start their own; an ended one has no buttons; axe finds nothing", async () => {
    actions = ["codes.view", "codes.prepare", "codes.start"];
    routes["GET /api/admin/codes"] = () => [200, [CODE({ madeBy: "me1" }), CODE({ id: "k2", code: "OLD1", state: "ended", used: 3, givenCredits: 36, maxCostToman: 0 })]];
    show("/dashboard/office/codes");
    const mine = (await screen.findByText("NOWRUZ")).closest("li")!, old = screen.getByText("OLD1").closest("li")!;
    expect(within(mine).queryByRole("button", { name: "شروع کد" })).toBeNull();
    expect(mine).toHaveTextContent("خودت ساخته‌ای؛ کس دیگری باید شروعش کند.");
    expect(within(mine).getByRole("button", { name: "پایان دادن" })).toBeInTheDocument();
    expect(within(old).queryAllByRole("button")).toHaveLength(0);
    expect(old).toHaveTextContent("۳ خرید · ۳۶ اعتبار هدیه داده شد");
    const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});
