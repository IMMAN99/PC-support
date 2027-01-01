import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { leave, SessionProvider, useSession } from "../session";

type Answer = [status: number, body: unknown];
const BASE = { email: "x@example.test", isSenior: false, twoFactorEnabled: true, username: "x", displayUsername: "x", phoneNumber: "09120000000", emailConfirmed: true, hasPassword: true };
const OWNER = { ...BASE, id: "o1", name: "ایمان مالک", role: "admin", applicationStatus: null, isOwner: true, inside: null };
const ADMIN = { ...OWNER, id: "m1", name: "مدیر دو", isOwner: false };
const later = () => new Date(Date.now() + 30 * 60_000).toISOString();
const inside = (role: string, more: object = {}) => ({ ...BASE, id: `${role}-1`, name: "علی رضایی", role, applicationStatus: role === "technician" ? "approved" : null, inside: { until: later() }, ...more });
const refused = (code: string, status = 403): Answer => [status, { statusCode: status, message: code }];
const CLOSED = "این کار از داخل حساب دیگری بسته است. به حساب خودت برگرد.";

let routes: Record<string, () => Answer>, calls: { at: string; body: unknown }[], left: string[];
const called = (at: string) => calls.filter((c) => c.at === at);
const LEAVE = "POST /api/auth/inside/leave", ENTER = "POST /api/auth/inside/enter";

beforeEach(() => {
  calls = []; left = []; sessionStorage.clear(); localStorage.clear();
  vi.spyOn(leave, "to").mockImplementation((u) => { left.push(u); });
  const row = (id: string, name: string, x: object = {}) => ({ id, name, email: `${id}@example.test`, twoFactorEnabled: true, banned: false, createdAt: "2026-12-01T00:00:00Z", phoneConfirmed: true, isOwner: false, isAdmin: false, ...x });
  routes = {
    "GET /api/me": () => [200, OWNER],
    "GET /api/me/permissions": () => [200, { admin: true, jobs: [], actions: ["staff.manage_admins", "requests.work", "audit.read", "balances.view", "applications.view"] }],
    "GET /api/messages": () => [200, { unread: 0, items: [] }],
    "GET /api/presence/me": () => [200, { available: true, onLeaveUntil: null }],
    "GET /api/queue": () => [200, { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [] }],
    "GET /api/technician/account": () => [200, { profile: { skills: [], tools: [], onSite: false, serviceArea: null, preferredHours: null }, changeRequests: [] }],
    "GET /api/customer/me": () => [200, { name: "علی رضایی", phone: "09120000000", contactMethod: "phone", address: "", devices: [] }],
    "GET /api/customer/plan": () => [200, null],
    "GET /api/customer/credits": () => [200, { creditToman: 7000, confirmHours: 48, inProcess: [], available: 100, held: 0, heldForJobs: 0, cashable: 100, lots: [], history: [], payments: [], cashouts: [] }],
    "GET /api/admin/admins": () => [200, [row("o1", "ایمان مالک", { isOwner: true, isAdmin: true }), row("o2", "مالک دو", { isOwner: true, isAdmin: true }), row("s1", "پشتیبان سه"), row("s2", "رفته چهار", { banned: true })]],
    [ENTER]: () => [200, { entered: true }],
    [LEAVE]: () => [200, { back: true }],
  };
  globalThis.fetch = vi.fn(async (u: string, init?: RequestInit) => {
    const at = `${init?.method ?? "GET"} ${String(u).split("?")[0]}`;
    calls.push({ at, body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
    const [status, body] = routes[at]?.() ?? [200, []];
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const bar = () => screen.findByRole("region", { name: "داخل حساب دیگر" });
const back = () => screen.findByRole("button", { name: "برگشت به حساب خودم" });

describe("the button «ورود به حساب»", () => {
  const buttons = () => screen.queryAllByRole("button", { name: /^ورود به حساب/ }).map((b) => b.getAttribute("aria-label"));

  it("an owner has it beside staff, but not beside an owner, himself or a blocked account", async () => {
    show("/dashboard/office/admins");
    await screen.findByText("پشتیبان سه", { selector: "td" });
    expect(buttons()).toEqual(["ورود به حساب «پشتیبان سه»"]);
  });
  it("an admin who is no owner has none", async () => {
    routes["GET /api/me"] = () => [200, ADMIN];
    show("/dashboard/office/admins");
    await screen.findByText("پشتیبان سه", { selector: "td" });
    expect(buttons()).toEqual([]);
  });

  const application = (banned: boolean) => ({ application: { id: "a1", userId: "t1", status: "approved", submittedAt: null, decidedAt: null, decisionReason: null, requestedItems: [], requestMessage: null, interviewAt: null, interviewOutcome: null, interviewNotes: null, notes: [] },
    user: { id: "t1", name: "نیما فنی", email: "t@example.test", emailVerified: true, phoneNumber: null, phoneNumberVerified: false, isSenior: false, banned }, profile: null, documents: [], declarations: [], missing: [], requestableItems: [] });
  it.each([[false, ["ورود به حساب «نیما فنی»"]], [true, []]] as const)("on the page of an application (blocked: %s)", async (banned, expected) => {
    routes["GET /api/admin/applications/a1"] = () => [200, application(banned)];
    show("/dashboard/office/applications/a1");
    await screen.findByRole("heading", { level: 1, name: "نیما فنی" });
    expect(buttons()).toEqual(expected);
  });
  it.each([[{}, 1], [{ isOwner: true }, 0], [{ banned: true }, 0]] as const)("on «اعتبار مشتری‌ها» %j", async (more, count) => {
    routes["POST /api/admin/credits/search"] = () => [200, [{ id: "c1", name: "09121112233", phone: null, available: 0 }]];
    routes["GET /api/admin/credits/c1"] = () => [200, { id: "c1", name: "09121112233", phone: null, available: 0, cashable: 0, held: 0, lots: [], ...more }];
    show("/dashboard/office/credits");
    fireEvent.change(await screen.findByLabelText(/جست‌وجوی مشتری/), { target: { value: "0912" } });
    fireEvent.click(await screen.findByRole("button", { name: /۰۹۱۲۱۱۱۲۲۳۳/ }));
    await screen.findByRole("heading", { level: 2, name: "۰۹۱۲۱۱۱۲۲۳۳" });
    expect(buttons()).toEqual(count ? ["ورود به حساب «۰۹۱۲۱۱۱۲۲۳۳»"] : []);
  });
});

describe("the window", () => {
  const open = async () => {
    show("/dashboard/office/admins");
    const button = await screen.findByRole("button", { name: "ورود به حساب «پشتیبان سه»" });
    button.focus();
    fireEvent.click(button);
    return { button, dlg: await screen.findByRole("dialog", { name: "ورود به حساب «پشتیبان سه»" }) };
  };
  const fill = (dlg: HTMLElement, reason: string, code: string) => {
    fireEvent.change(within(dlg).getByLabelText("دلیل"), { target: { value: reason } });
    fireEvent.change(within(dlg).getByLabelText("رقم ۱ از ۶"), { target: { value: code } });
  };
  const send = (dlg: HTMLElement) => within(dlg).getByRole("button", { name: "ورود به حساب" });

  it("sends the reason and the code, clears the search text, tells the other tabs and opens the first page", async () => {
    sessionStorage.setItem("pp-search:audit", "x"); sessionStorage.setItem("other", "y");
    const { dlg } = await open();
    expect(dlg).toHaveTextContent("صفحه‌های او را می‌بینی و می‌توانی کارهایش را انجام بدهی. هر کار با نام خودت در گزارش فعالیت ثبت می‌شود و بعد از ۳۰ دقیقه به حساب خودت برمی‌گردی.");
    expect(send(dlg)).toBeDisabled();
    fill(dlg, "xy", "۱۲۳۴۵۶");
    expect(send(dlg)).toBeDisabled();
    fill(dlg, " کمک به او ", "۱۲۳۴۵۶");
    const r = await axe.run(dlg, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    fireEvent.click(send(dlg));
    await waitFor(() => expect(left).toEqual(["/"]));
    expect(called(ENTER).map((c) => c.body)).toEqual([{ userId: "s1", reason: "کمک به او", code: "123456" }]);
    expect(localStorage.getItem("pp-inside")).toBe("s1");
    expect(sessionStorage.getItem("pp-search:audit")).toBeNull();
    expect(sessionStorage.getItem("other")).toBe("y");
  });
  it("a wrong code keeps the reason and asks for a new code", async () => {
    routes[ENTER] = () => refused("OWNER_SKIP_CODE_WRONG");
    const { dlg } = await open();
    fill(dlg, "کمک به او", "111111");
    fireEvent.click(send(dlg));
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("کد درست نیست یا قبلاً استفاده شده؛ کد تازه را بنویس.");
    expect(within(dlg).getByLabelText("دلیل")).toHaveValue("کمک به او");
    expect(within(dlg).getByLabelText("رقم ۱ از ۶")).toHaveValue("");
    expect(left).toEqual([]);
    expect(localStorage.getItem("pp-inside")).toBeNull();
  });
  it.each([["OWNER_CLOSED", "نمی‌توانی وارد حساب یک مالک شوی."], ["OWNER_ONLY", "فقط مالک می‌تواند این کار را انجام بدهد."], ["USER_NOT_FOUND", "این حساب پیدا نشد."], ["INSIDE_CLOSED", CLOSED],
    ["ACCOUNT_LOCKED", "به‌خاطر چند تلاش ناموفق، این حساب دست‌کم ۱۵ دقیقه قفل شد."]])("%s has its own text", async (code, text) => {
    routes[ENTER] = () => refused(code);
    const { dlg } = await open();
    fill(dlg, "کمک به او", "111111");
    fireEvent.click(send(dlg));
    expect(await within(dlg).findByRole("alert")).toHaveTextContent(text);
  });
  it("focus starts at the reason, stays inside and goes back to the button on Escape", async () => {
    const { button, dlg } = await open();
    expect(within(dlg).getByLabelText("دلیل")).toHaveFocus();
    fireEvent.keyDown(dlg, { key: "Tab", shiftKey: true });
    expect(within(dlg).getByRole("button", { name: "انصراف" })).toHaveFocus();
    fireEvent.keyDown(dlg, { key: "Tab" });
    expect(within(dlg).getByLabelText("دلیل")).toHaveFocus();
    fireEvent.keyDown(dlg, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button).toHaveFocus();
    expect(called(ENTER)).toEqual([]);
  });
});

describe("the bar", () => {
  it("nobody inside: no bar", async () => {
    show("/dashboard/office/admins");
    await screen.findByText("پشتیبان سه", { selector: "td" });
    expect(screen.queryByRole("button", { name: "برگشت به حساب خودم" })).toBeNull();
  });
  it.each([["technician", "/dashboard/tech"], ["technician", "/dashboard/my/info"], ["customer", "/dashboard/my"], ["customer", "/dashboard/my/info"], ["customer", "/dashboard/my/credits"], ["admin", "/dashboard/my/info"], ["customer", "/no/such/page"]])("%s at %s: the name and the way back, read out once", async (role, path) => {
    routes["GET /api/me"] = () => [200, inside(role)];
    show(path);
    const b = await bar();
    await waitFor(() => expect(within(b).getByRole("status")).toHaveTextContent("داخل حساب «علی رضایی» هستی"));
    expect(within(b).getByRole("status")).toHaveAttribute("title", "علی رضایی");
    expect(b.querySelector("svg")).toHaveAttribute("data-arrow", "back");
    await back();
  });
  it("a number used as a name has Persian digits", async () => {
    routes["GET /api/me"] = () => [200, inside("customer", { name: "09121112233" })];
    show("/dashboard/my");
    await waitFor(async () => expect(await bar()).toHaveTextContent("داخل حساب «۰۹۱۲۱۱۱۲۲۳۳» هستی"));
  });
  it("one press goes back, once", async () => {
    routes["GET /api/me"] = () => [200, inside("customer")];
    sessionStorage.setItem("pp-search:x", "x");
    show("/dashboard/my");
    const b = await back();
    expect(localStorage.getItem("pp-inside")).toBe("customer-1");   // a tab that was opened later knows it too
    fireEvent.click(b); fireEvent.click(b);
    await waitFor(() => expect(left).toEqual(["/"]));
    expect(called(LEAVE).map((c) => c.body)).toEqual([{}]);
    expect(localStorage.getItem("pp-inside")).toBeNull();
    expect(sessionStorage.getItem("pp-search:x")).toBeNull();
  });
  it("already back in another tab (NOT_INSIDE): the owner's page opens", async () => {
    routes["GET /api/me"] = () => [200, inside("customer")];
    routes[LEAVE] = () => refused("NOT_INSIDE", 400);
    show("/dashboard/my");
    fireEvent.click(await back());
    await waitFor(() => expect(left).toEqual(["/"]));
  });
  it("the owner's own sign-in is over: the login page says so", async () => {
    routes["GET /api/me"] = () => [200, inside("customer")];
    routes[LEAVE] = () => [200, { back: false }];
    const { unmount } = show("/dashboard/my");
    fireEvent.click(await back());
    await waitFor(() => expect(left).toHaveLength(1));
    expect(left[0]).toMatch(/^\/login\?/);
    unmount();
    routes["GET /api/me"] = () => [401, {}];
    show(left[0]);
    expect(await screen.findByText("زمانت تمام شد؛ دوباره وارد شو.")).toBeInTheDocument();
  });
  it("no connection: it says so and can be pressed again", async () => {
    routes["GET /api/me"] = () => [200, inside("customer")];
    routes[LEAVE] = () => { throw new TypeError("offline"); };
    show("/dashboard/my");
    fireEvent.click(await back());
    await waitFor(async () => expect(await bar()).toHaveTextContent("مشکلی پیش آمد؛ دوباره امتحان کن."));
    expect(left).toEqual([]);
    routes[LEAVE] = () => [200, { back: true }];
    fireEvent.click(await back());
    await waitFor(() => expect(left).toEqual(["/"]));
  });
});

describe("the time is over", () => {
  it.each([["the computer wakes up", () => document.dispatchEvent(new Event("visibilitychange"))], ["the window gets focus", () => window.dispatchEvent(new Event("focus"))], ["the page stays open", () => vi.advanceTimersByTime(20_000)]])("%s: back in the own account", async (_n, wake) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const until = later();
    routes["GET /api/me"] = () => (Date.now() < Date.parse(until) ? [200, inside("customer", { inside: { until } })] : [401, {}]);
    show("/dashboard/my");
    await back();
    await act(async () => { wake(); });
    expect(called(LEAVE)).toEqual([]);   // not yet
    vi.setSystemTime(Date.parse(until) + 60_000);
    await act(async () => { wake(); });
    await waitFor(() => expect(left).toEqual(["/"]));
    expect(called(LEAVE)).toHaveLength(1);
  });
  it("this computer's clock runs ahead: the server still says inside, so the owner stays", async () => {
    routes["GET /api/me"] = () => [200, inside("customer", { inside: { until: new Date(Date.now() - 60_000).toISOString() } })];
    show("/dashboard/my");
    await back();
    const before = called("GET /api/me").length;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(called("GET /api/me").length).toBeGreaterThan(before));
    expect(called(LEAVE)).toEqual([]);
  });
  it("it ended early (the person's password changed): the next refused call goes back, not to an error", async () => {
    routes["GET /api/me"] = () => [200, inside("customer")];
    show("/dashboard/my/info");
    await screen.findByLabelText("نشانی");
    routes["GET /api/me"] = () => [401, {}];
    routes["PATCH /api/customer/me"] = () => [401, {}];
    fireEvent.click(screen.getAllByRole("button", { name: "ذخیره" })[0]);
    await waitFor(() => expect(left).toEqual(["/"]));
    expect(called(LEAVE)).toHaveLength(1);
  });
  it("a page opened after it: leave, then the own page", async () => {
    localStorage.setItem("pp-inside", "c1");
    routes["GET /api/me"] = () => [401, {}];
    show("/dashboard/my");
    await waitFor(() => expect(left).toEqual(["/"]));
    expect(called(LEAVE)).toHaveLength(1);
    expect(localStorage.getItem("pp-inside")).toBeNull();   // so the next load can't do it again
    expect(screen.queryByText("شمارهٔ موبایل، نام کاربری یا ایمیل")).toBeNull();
  });
  it("leave fails too: the login page, no loop", async () => {
    localStorage.setItem("pp-inside", "c1");
    routes["GET /api/me"] = () => [401, {}];
    routes[LEAVE] = () => [500, {}];
    show("/dashboard/my");
    expect(await screen.findByText("شمارهٔ موبایل، نام کاربری یا ایمیل")).toBeInTheDocument();
    expect(called(LEAVE)).toHaveLength(1);
    expect(left).toEqual([]);
  });
  it("a normal 401 without being inside asks nothing", async () => {
    routes["GET /api/me"] = () => [401, {}];
    show("/dashboard/my");
    await screen.findByText("شمارهٔ موبایل، نام کاربری یا ایمیل");
    expect(called(LEAVE)).toEqual([]);
  });
});

describe("no clear answer while inside", () => {
  it("a server error on the first load still shows the way back", async () => {
    localStorage.setItem("pp-inside", "customer-1");
    routes["GET /api/me"] = () => [500, {}];
    vi.spyOn(console, "error").mockImplementation(() => {});
    show("/dashboard/my");
    fireEvent.click(await back());
    await waitFor(() => expect(left).toEqual(["/"]));
  });
  it("a server error later keeps the page and the bar", async () => {
    let again!: () => Promise<unknown>;
    const Ask = () => { again = useSession().refresh; return null; };
    routes["GET /api/me"] = () => [200, inside("customer")];
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/my"]}><Ask /><App /></MemoryRouter></SessionProvider>);
    await bar();
    routes["GET /api/me"] = () => [500, {}];
    await act(async () => { await again(); });
    expect(await bar()).toHaveTextContent("داخل حساب «علی رضایی» هستی");
  });
  it("the last five minutes are said in the bar", async () => {
    routes["GET /api/me"] = () => [200, { ...inside("customer"), inside: { until: new Date(Date.now() + 4 * 60_000).toISOString() } }];
    show("/dashboard/my");
    await waitFor(async () => expect(await bar()).toHaveTextContent("کمتر از ۵ دقیقه مانده"));
  });
});

describe("other tabs", () => {
  const change = (value: string | null) => {
    if (value) localStorage.setItem("pp-inside", value); else localStorage.removeItem("pp-inside");
    window.dispatchEvent(new StorageEvent("storage", { key: "pp-inside", newValue: value }));
  };
  it("the owner's tab opens the other account too, and leaves it too", async () => {
    sessionStorage.setItem("pp-search:x", "x");
    const { unmount } = show("/dashboard/office/admins");
    await screen.findByText("پشتیبان سه", { selector: "td" });
    window.dispatchEvent(new StorageEvent("storage", { key: "portal-theme" }));
    expect(left).toEqual([]);
    change("s1");
    expect(left).toEqual(["/"]);
    expect(sessionStorage.getItem("pp-search:x")).toBeNull();
    unmount();
    routes["GET /api/me"] = () => [200, inside("customer")];
    show("/dashboard/my");
    await back();
    await waitFor(() => { change(null); expect(left).toEqual(["/", "/"]); });   // the bar can show a moment before the page listens
  });
  it("the browser's Back brings an old page of the owner: it loads again", async () => {
    show("/dashboard/office/admins");
    await screen.findByText("پشتیبان سه", { selector: "td" });
    const shown = () => { const e = new Event("pageshow"); Object.defineProperty(e, "persisted", { value: true }); window.dispatchEvent(e); };
    shown();
    expect(left).toEqual([]);   // nothing changed meanwhile
    localStorage.setItem("pp-inside", "s1");
    shown();
    expect(left).toEqual(["/"]);
  });
});

describe("closed inside", () => {
  it.each([["technician", "/dashboard/tech", {}], ["admin", "/dashboard/office/work", {}]])("%s: no «خروج», no messages, no availability, no heartbeat", async (role, path) => {
    routes["GET /api/me"] = () => [200, inside(role)];
    show(path);
    await back();
    await screen.findByText(/الان درخواست فعالی نداری/);
    fireEvent.click(screen.getByRole("button", { name: "منو" }));
    expect(screen.queryByRole("button", { name: "خروج" })).toBeNull();
    expect(screen.queryByRole("button", { name: /پیام‌ها/ })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(calls.filter((c) => /\/api\/(messages|presence\/)/.test(c.at))).toEqual([]);
  });
  it.each([["technician", "/dashboard/my/info", "پروفایل کاری"], ["admin", "/dashboard/my/info", "نام"], ["customer", "/dashboard/my/info", "دستگاه‌ها"]])("%s: no «ورود و امنیت»", async (role, path, other) => {
    routes["GET /api/me"] = () => [200, inside(role)];
    show(path);
    await screen.findByRole("heading", { name: other });
    expect(screen.queryByRole("heading", { name: "ورود و امنیت" })).toBeNull();
  });
  it("a staff member without a confirmed number: no number form", async () => {
    routes["GET /api/me"] = () => [200, inside("admin", { numberNeeded: true })];
    show("/dashboard/my/info");
    await screen.findByRole("heading", { name: "نام" });
    expect(screen.queryByRole("heading", { name: "موبایل" })).toBeNull();
    expect(screen.getByText("این شخص هنوز شمارهٔ موبایلش را تأیید نکرده؛ تا آن موقع بخش‌های کاری او بسته است.")).toBeInTheDocument();
  });
  it("signing out from code goes back, without a heartbeat or a sign-out", async () => {
    routes["GET /api/me"] = () => [200, inside("technician")];
    function Out() { const { me, signOut } = useSession(); return me && <button onClick={() => void signOut()}>out</button>; }
    render(<SessionProvider><Out /></SessionProvider>);
    fireEvent.click(await screen.findByText("out"));
    await waitFor(() => expect(left).toEqual(["/"]));
    expect(called(LEAVE)).toHaveLength(1);
    expect(calls.filter((c) => /heartbeat|sign-out/.test(c.at))).toEqual([]);
  });
  it.each(["#from-site", "#signin=abc.11111111-2222-3333-4444-555555555555"])("the website's %s changes nothing", async (hash) => {
    localStorage.setItem("pp-inside", "customer-1");
    sessionStorage.setItem("pp-arriving", "11111111-2222-3333-4444-555555555555");
    routes["GET /api/me"] = () => [200, inside("customer")];
    window.history.replaceState(null, "", `/dashboard/my${hash}`);
    show("/dashboard/my");
    await back();
    expect(left).toEqual([]);
    expect(calls.some((c) => c.at.includes("one-time-token"))).toBe(false);
    expect(window.location.hash).toBe("");
    window.history.replaceState(null, "", "/");
  });
  it("buying credit, cashing out and deleting the account say why", async () => {
    routes["GET /api/me"] = () => [200, inside("customer")];
    routes["POST /api/customer/payments"] = routes["POST /api/customer/cashouts"] = routes["DELETE /api/customer/me"] = () => refused("INSIDE_CLOSED");
    const { unmount } = show("/dashboard/my/credits");
    fireEvent.click((await screen.findAllByRole("button", { name: "پرداخت با زرین‌پال" }))[0]);
    expect(await screen.findByText(CLOSED)).toBeInTheDocument();
    unmount();
    const second = show("/dashboard/my/credits");
    const form = (await screen.findByLabelText(/شبا/)).closest("section, form") as HTMLElement;
    fireEvent.change(screen.getByLabelText(/شبا/), { target: { value: "IR820540102680020817909002" } });
    fireEvent.change(within(form).getByLabelText(/تعداد/), { target: { value: "50" } });
    fireEvent.change(within(form).getByLabelText(/صاحب/), { target: { value: "علی رضایی" } });
    fireEvent.click(within(form).getByRole("button", { name: /برداشت/ }));
    expect(await screen.findByText(CLOSED)).toBeInTheDocument();
    second.unmount();
    show("/dashboard/my/info");
    fireEvent.click(await screen.findByRole("button", { name: "حذف حساب" }));
    fireEvent.click(await screen.findByRole("button", { name: "پاک کردن حساب" }));
    expect(await screen.findByText(CLOSED)).toBeInTheDocument();
  });
});

it("«گزارش فعالیت» names the account an action was done inside", async () => {
  const row = (id: string, action: string, insideOfName: string | null) => ({ id, action, actorId: "o1", actorName: "ایمان مالک", actorRole: "admin", target: null, details: { reason: "کمک" }, ip: null, createdAt: "2026-12-30T08:00:00Z", insideOfName });
  routes["POST /api/admin/audit/search"] = () => [200, { items: [row("1", "owner.inside_action", "09121112233"), row("2", "owner.entered", null), { ...row("3", "customer.request_cancelled", null), details: { insideOf: "gone-1" } }], total: 3, nextCursor: null }];
  show("/dashboard/office/audit");
  const cell = (await screen.findByText("از داخل حساب ۰۹۱۲۱۱۱۲۲۳۳")).closest("td")!;
  expect(cell).toHaveTextContent("ایمان مالک");
  expect(screen.getAllByText(/از داخل حساب/).map((e) => e.textContent)).toEqual(["از داخل حساب ۰۹۱۲۱۱۱۲۲۳۳", "از داخل حساب حذف‌شده"]);
  expect(screen.getByRole("cell", { name: "کار مالک داخل حساب" })).toBeInTheDocument();
  expect(screen.getByRole("cell", { name: "مالک وارد حساب شد" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "مالک از حساب برگشت" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "مالک (همه)" })).toBeInTheDocument();
});
