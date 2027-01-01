import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import axe from "axe-core";
import { App } from "../App";
import { SessionProvider } from "../session";
import { nextPage } from "../pages/Login";
import { puzzleResponse } from "./hcPuzzle";

const BASE = { id: "u1", email: "u@example.test", name: "سارا", isSenior: false, twoFactorEnabled: false, username: "sara", displayUsername: "Sara", phoneNumber: "09123456789", applicationStatus: null, more: false, setup: false };
const CUSTOMER = { ...BASE, role: "customer" }, STAFF = { ...BASE, role: "admin", twoFactorEnabled: true }, TECH = { ...BASE, role: "technician", applicationStatus: "approved" };
type Answer = [number, unknown];
let me: object | null, calls: { path: string; body: any }[], routes: Record<string, (body: any) => Answer>;
const where = () => screen.getByTestId("where").textContent;
function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; }
const show = (at = "/login") => render(<SessionProvider><MemoryRouter initialEntries={[at]}><App /><Where /></MemoryRouter></SessionProvider>);
const sent = (step: string) => calls.filter((c) => c.path === `/api/auth/login/${step}`).map((c) => c.body);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const boxes = () => screen.getAllByLabelText(/^رقم [۱-۶] از ۶$/) as HTMLInputElement[];
/** The code step, once the SMS is out. */
const codeStep = async () => { await screen.findByRole("group", { name: "کد" }); await screen.findByText(/^کد به/); };
const NAME = "شمارهٔ موبایل، نام کاربری یا ایمیل";
async function name(value: string) { await screen.findByLabelText(NAME); type(NAME, value); click("ادامه"); }

beforeEach(() => {
  me = null; calls = [];
  routes = {
    start: (b) => [200, { done: false, ways: /^09\d{9}$/.test(b?.name) ? ["sms", "password"] : ["password"] }],
    send: () => [200, { sent: true }], prove: () => [401, { code: "WRONG_CODE" }],
  };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url), body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === "/api/human-check") return puzzleResponse();
    calls.push({ path, body });
    const step = /^\/api\/auth\/login\/(\w+)$/.exec(path)?.[1];
    const [status, out] = step ? routes[step](body) : path === "/api/me" ? (me ? [200, me] : [401, {}]) : [200, []];
    return new Response(JSON.stringify(out), { status: status as number });
  }) as unknown as typeof fetch;
});

describe("one login page", () => {
  it("a mobile number gets its SMS code at once and lands on the page that was asked for", async () => {
    show("/dashboard/my/credits?plan=home");
    await waitFor(() => expect(where()).toBe("/login?next=%2Fdashboard%2Fmy%2Fcredits%3Fplan%3Dhome"));
    await name("۰۹۱۲۳۴۵۶۷۸۹");
    await codeStep();
    expect(screen.getByText("0912•••6789")).toBeInTheDocument();
    expect([sent("start"), sent("send")]).toEqual([[{ name: "09123456789" }], [{ way: "sms" }]]);
    routes.prove = () => { me = CUSTOMER; return [200, { done: true }]; };
    fireEvent.change(boxes()[0], { target: { value: "۱۲۳۴۵۶" } });
    click("تأیید");
    await waitFor(() => expect(where()).toBe("/dashboard/my/credits?plan=home"));
    expect(sent("prove")).toEqual([{ way: "sms", value: "123456" }]);
  });

  it("a number may use its password instead, and go back to the code without a second SMS", async () => {
    show(); await name("09123456789");
    await codeStep();
    click("با رمز وارد می‌شوم");
    expect(screen.getByLabelText("رمز عبور")).toHaveFocus();
    click("با کد پیامکی وارد می‌شوم");
    expect(await screen.findByRole("group", { name: "کد" })).toBeInTheDocument();
    expect(sent("send")).toHaveLength(1);
  });

  it("username, password, then the app; SMS and backup code are one press away", async () => {
    routes.prove = (b) => b.way === "password" ? [200, { done: false, ways: ["app", "backup", "sms"], phone: "0912***6789" }] : (me = TECH, [200, { done: true }]);
    show(); await name(" sara_k ");
    expect(sent("start")).toEqual([{ name: "sara_k" }]);
    await screen.findByLabelText("رمز عبور");
    expect(screen.getByRole("link", { name: "رمزم را فراموش کرده‌ام" })).toHaveAttribute("href", "/recover");
    type("رمز عبور", "correct horse"); click("ورود");
    expect(await screen.findByText("کد ۶ رقمی برنامهٔ کدساز (Authenticator) را بنویس.")).toBeInTheDocument();
    expect(sent("send")).toHaveLength(0);
    click("کد پشتیبان دارم");
    expect(screen.getByLabelText("کد پشتیبان")).toHaveFocus();
    click("کد را پیامک کن");
    expect(await screen.findByText("0912•••6789")).toBeInTheDocument();
    expect(sent("send")).toHaveLength(1);
    fireEvent.change(boxes()[0], { target: { value: "654321" } }); click("تأیید");
    await waitFor(() => expect(where()).toBe("/dashboard/tech"));
    expect(sent("prove")).toEqual([{ way: "password", value: "correct horse" }, { way: "sms", value: "654321" }]);
  });

  it("without the app the second step is the SMS code, sent at once", async () => {
    routes.prove = () => [200, { done: false, ways: ["sms"], phone: "0912***6789" }];
    show(); await name("sara_k");
    await screen.findByLabelText("رمز عبور"); type("رمز عبور", "x"); click("ورود");
    await codeStep();
    expect(sent("send")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "با رمز وارد می‌شوم" })).toBeNull();
  });

  it.each([
    [401, "WRONG_PASSWORD", "نام یا رمز درست نیست."],
    [429, "ACCOUNT_LOCKED", /قفل شد/],
  ])("wrong password: %i %s", async (status, code, text) => {
    routes.prove = () => [status, { code }];
    show(); await name("sara_k");
    await screen.findByLabelText("رمز عبور"); type("رمز عبور", "x"); click("ورود");
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
  });

  it("wrong code; then too many codes; then the sign-in runs out and starts again", async () => {
    show(); await name("09123456789");
    await codeStep();
    fireEvent.change(boxes()[0], { target: { value: "000000" } }); click("تأیید");
    expect(await screen.findByRole("alert")).toHaveTextContent("کد درست نیست یا وقتش تمام شده؛ دوباره امتحان کن.");
    expect(boxes()[0]).toHaveValue("");
    routes.prove = () => [401, { code: "SIGN_IN_OVER" }];
    fireEvent.change(boxes()[0], { target: { value: "111111" } }); click("تأیید");
    expect(await screen.findByLabelText(NAME)).toHaveValue("09123456789");
    expect(screen.getByRole("alert")).toHaveTextContent("زمان ورود تمام شد؛ دوباره شروع کن.");
    routes.send = () => [429, { message: "TOO_MANY_CODES" }];
    click("ادامه");
    expect(await screen.findByText("تعداد درخواست کد زیاد شد؛ کمی بعد دوباره امتحان کن.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "با رمز وارد می‌شوم" })).toBeInTheDocument();
  });

  it("the code can be asked again after a minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show(); await name("09123456789");
      await codeStep();
      expect(screen.getByRole("button", { name: /^ارسال دوباره \(/ })).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      click("ارسال دوباره");
      await waitFor(() => expect(sent("send")).toHaveLength(2));
    } finally { vi.useRealTimers(); }
  });

  it("another name starts from the beginning; a bad number never leaves the page", async () => {
    show(); await name("sara_k");
    await screen.findByLabelText("رمز عبور");
    click("نام دیگری");
    expect(screen.getByLabelText(NAME)).toHaveValue("");
    await name("0912345");
    expect(screen.getByRole("alert")).toHaveTextContent("شمارهٔ موبایل را درست وارد کن");
    expect(sent("start")).toHaveLength(1);
  });

  it("no connection: a plain message, and the same button works again", async () => {
    const real = globalThis.fetch;
    show(); await screen.findByLabelText(NAME);
    globalThis.fetch = vi.fn(async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    await name("sara_k");
    await screen.findByRole("alert");
    globalThis.fetch = real; click("ادامه");
    expect(await screen.findByLabelText("رمز عبور")).toBeInTheDocument();
  });

  it("a worker with the website's SMS sign-in is asked for the password, then goes on", async () => {
    me = { ...TECH, more: true };
    routes.start = (b) => (b?.name === undefined ? [200, { done: false, ways: ["password"] }] : [500, {}]);
    routes.prove = () => { me = TECH; return [200, { done: true }]; };
    show("/dashboard/my/credits");
    expect(await screen.findByText("برای باز کردن این بخش، یک بار دیگر هویتت را تأیید کن.")).toBeInTheDocument();
    expect(where()).toBe("/login?next=%2Fdashboard%2Fmy%2Fcredits");
    expect(document.querySelector(".pv-side, .menu-btn")).toBeNull();
    type("رمز عبور", "x"); click("ورود");
    await waitFor(() => expect(where()).toBe("/dashboard/my/credits"));
  });

  it("a customer's sign-in from before the update goes on with an SMS code, not with a password they may not have", async () => {
    me = { ...CUSTOMER, more: true };
    routes.start = () => [200, { done: false, ways: ["password", "sms"], phone: "0912***6789" }];
    show("/dashboard/my");
    await codeStep();
    expect(sent("send")).toHaveLength(1);
  });

  it("a worker without a second way sees only the setup page", async () => {
    me = { ...STAFF, twoFactorEnabled: false, phoneNumber: null, more: true, setup: true };
    show("/dashboard/office/requests");
    expect(await screen.findByRole("heading", { name: "یک راه دوم برای ورود بساز" })).toBeInTheDocument();
    expect(where()).toBe("/setup");
    expect(screen.getByLabelText("شمارهٔ موبایل")).toBeInTheDocument();
    click("برنامهٔ کدساز را فعال می‌کنم");
    expect(screen.getByLabelText(/رمز عبورت را دوباره وارد کن/)).toBeInTheDocument();
  });

  it("an owner with a number but no app goes straight to the app", async () => {
    me = { ...STAFF, isOwner: true, twoFactorEnabled: false, more: true, setup: true };
    show("/setup");
    expect(await screen.findByLabelText(/رمز عبورت را دوباره وارد کن/)).toBeInTheDocument();
    expect(screen.queryByLabelText("شمارهٔ موبایل")).toBeNull();
  });

  it.each([["/signin", "/login"], ["/customer/signin?next=%2Fcustomer%2Fcredits", "/login?next=%2Fcustomer%2Fcredits"], ["/dashboard/office/audit", "/login?next=%2Fdashboard%2Foffice%2Faudit"], ["/", "/login"]])("%s leads to %s", async (from, to) => {
    show(from);
    await waitFor(() => expect(where()).toBe(to));
  });

  it("only pages of our own portal are accepted as the next one", () => {
    for (const bad of [null, "", "//evil.example/x", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "customer", "/login?next=/login", "/signin", "/\t/evil.example", "//", "/\\", "/.//evil.example/a", "/x/..//evil.example"]) expect(nextPage(bad), String(bad)).toBeNull();
    expect(nextPage("/dashboard/my/credits?plan=home")).toBe("/dashboard/my/credits?plan=home");
    expect(nextPage("/dashboard/office/requests/5")).toBe("/dashboard/office/requests/5");
  });

  it("no serious accessibility problem on any step", async () => {
    const ok = async () => { const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } }); expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]); };
    show(); await screen.findByLabelText(NAME); await ok();
    await name("09123456789"); await codeStep(); await ok();
    click("با رمز وارد می‌شوم"); await ok();
  });
});
