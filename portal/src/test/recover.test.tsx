import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import axe from "axe-core";
import { App } from "../App";
import { DeskNumber, RecoverCode } from "../components/RecoverCode";
import { errorText } from "../fa";
import { SessionProvider } from "../session";
import { puzzleResponse } from "./hcPuzzle";

type Answer = [number, unknown];
let calls: { path: string; body: any }[], routes: Record<string, (body: any) => Answer>;
const sent = (step: string) => calls.filter((c) => c.path === `/api/auth/reset/${step}`).map((c) => c.body);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const NAME = "شمارهٔ موبایل، نام کاربری یا ایمیل";
function Where() { return <output data-testid="where">{useLocation().pathname}</output>; }
const show = (at: string | { pathname: string; state: unknown } = "/recover") => render(<SessionProvider><MemoryRouter initialEntries={[at]}><App /><Where /></MemoryRouter></SessionProvider>);
const start = async (name = "sara") => { show(); await screen.findByLabelText(NAME); type(NAME, name); click("ادامه"); await screen.findByText("کد را از کجا بگیریم؟"); };
const code = async (v = "۱۲۳۴۵۶") => { fireEvent.change((await screen.findAllByLabelText(/^رقم ۱ از ۶$/))[0], { target: { value: v } }); click("تأیید"); };

beforeEach(() => {
  calls = [];
  routes = { start: () => [200, { ways: ["sms", "email", "app"] }], send: () => [200, { sent: true }], prove: () => [200, { done: true }], finish: () => [200, { done: true }] };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url), body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === "/api/human-check") return puzzleResponse();
    calls.push({ path, body });
    const step = /^\/api\/auth\/reset\/(\w+)$/.exec(path)?.[1];
    const [status, out] = step ? routes[step](body) : path === "/api/me" ? [401, {}] : [200, []];
    return new Response(JSON.stringify(out), { status: status as number });
  }) as unknown as typeof fetch;
});

describe("forgotten password", () => {
  it("name, a way, the code, the new password; the wording promises no message", async () => {
    await start("۰۹۱۲۳۴۵۶۷۸۹");
    expect(sent("start")).toEqual([{ name: "09123456789" }]);
    click("پیامک به شمارهٔ حسابم");
    expect(await screen.findByText(/^اگر این حساب شمارهٔ تأییدشده داشته باشد/)).toBeInTheDocument();
    expect(sent("send")).toEqual([{ way: "sms" }]);
    expect(screen.getByRole("button", { name: /ارسال دوباره/ })).toBeDisabled();
    await code();
    await screen.findByLabelText("رمز جدید");
    expect(sent("prove")).toEqual([{ way: "sms", value: "123456" }]);
    type("رمز جدید", "a-long-new-password"); type("تکرار رمز جدید", "another-long-one"); click("ذخیرهٔ رمز");
    expect(await screen.findByText("رمز جدید و تکرارش یکی نیستند.")).toBeInTheDocument();
    expect(sent("finish")).toEqual([]);
    type("تکرار رمز جدید", "a-long-new-password"); click("ذخیرهٔ رمز");
    expect(await screen.findByText(/رمزت عوض شد/)).toBeInTheDocument();
    expect(sent("finish")).toEqual([{ password: "a-long-new-password" }]);
    expect(screen.getByRole("link", { name: "وارد شو" })).toHaveAttribute("href", "/login");
  });

  it("an owner is asked for the second code", async () => {
    routes.prove = (b) => (b.way === "app" ? [200, { done: false, ways: ["email"] }] : [200, { done: true }]);
    await start(); click("برنامهٔ کدساز");
    await code();
    expect(await screen.findByText(/یک کد دیگر هم لازم است/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "کد حضوری دارم" })).toBeNull();
    expect(screen.queryByRole("button", { name: "برنامهٔ کدساز" })).toBeNull();
    click("ایمیل حسابم"); await code("654321");
    expect(await screen.findByLabelText("رمز جدید")).toBeInTheDocument();
    expect(sent("send")).toEqual([{ way: "email" }]);
  });

  it("a code given in person has 8 digits and sends nothing", async () => {
    await start(); click("کد حضوری دارم");
    type("کد حضوری", "۱۲۳۴۵۶۷"); expect(screen.getByRole("button", { name: "تأیید" })).toBeDisabled();
    type("کد حضوری", "۱۲۳۴۵۶۷۸"); await waitFor(() => expect(screen.getByRole("button", { name: "تأیید" })).toBeEnabled()); click("تأیید");
    await screen.findByLabelText("رمز جدید");
    expect([sent("send"), sent("prove")]).toEqual([[], [{ way: "person", value: "12345678" }]]);
  });

  it("wrong code, too many codes, no second way, and a try that ran out each say what to do", async () => {
    routes.send = () => [429, { message: "TOO_MANY_CODES" }];
    await start(); click("پیامک به شمارهٔ حسابم");
    expect(await screen.findByText(/تعداد درخواست کد زیاد شد/)).toBeInTheDocument();
    routes.send = () => [200, { sent: true }]; routes.prove = () => [401, { code: "WRONG_CODE" }];
    click("پیامک به شمارهٔ حسابم"); await code();
    expect(await screen.findByText(/کد درست نیست/)).toBeInTheDocument();
    routes.prove = () => [403, { code: "NO_SECOND_WAY" }]; await code();
    expect(await screen.findByText(/راه دومی نمی‌ماند/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ایمیل حسابم" })).toBeInTheDocument();
    routes.send = () => [401, { code: "RESET_OVER" }]; click("ایمیل حسابم");
    expect(await screen.findByText(/زمان این کار تمام شد/)).toBeInTheDocument();
    expect(screen.getByLabelText(NAME)).toHaveValue("sara");
  });

  it("back to the same way within a minute: the code that is on its way is typed, not asked for again", async () => {
    await start(); click("پیامک به شمارهٔ حسابم"); await screen.findByRole("group", { name: "کد" });
    click("راه دیگر"); click("پیامک به شمارهٔ حسابم"); await screen.findByRole("group", { name: "کد" });
    expect(sent("send")).toEqual([{ way: "sms" }]);
    click("راه دیگر"); click("ایمیل حسابم"); await screen.findByText(/^اگر این حساب ایمیل داشته باشد/);
    expect(sent("send")).toEqual([{ way: "sms" }, { way: "email" }]);
  });

  it("the old address leads here, the name comes along from the login page, and each step passes the accessibility scan", async () => {
    show("/forgot"); await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/recover"));
    cleanup();
    show({ pathname: "/recover", state: { name: "ali_t" } });
    expect(await screen.findByLabelText(NAME)).toHaveValue("ali_t");
    const scan = async () => expect((await axe.run(document.querySelector("main")!, { rules: { "color-contrast": { enabled: false } } })).violations.map((v) => v.id)).toEqual([]);
    click("ادامه"); await screen.findByText("کد را از کجا بگیریم؟"); await scan();
    click("ایمیل حسابم"); await screen.findByRole("group", { name: "کد" }); await scan();
    await code(); await screen.findByLabelText("رمز جدید"); await scan();
  });
});

describe("the first sign-in after an SMS reset", () => {
  it("says why, and sends the email code", async () => {
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const p = String(url), b = init?.body ? JSON.parse(String(init.body)) : {};
      if (p.endsWith("/login/start")) return new Response(JSON.stringify({ done: false, ways: ["password"] }));
      if (p.endsWith("/login/prove") && b.way === "password") return new Response(JSON.stringify({ done: false, ways: ["email"], reset: "sms" }));
      return inner(url, init);
    }) as unknown as typeof fetch;
    show("/login"); await screen.findByLabelText(NAME); type(NAME, "ali_t"); click("ادامه");
    fireEvent.change(await screen.findByLabelText("رمز عبور"), { target: { value: "a-long-new-password" } }); click("ورود");
    expect(await screen.findByText(/^رمزت را با پیامک عوض کردی/)).toBeInTheDocument();
    expect(screen.getByText(/به ایمیلت فرستاده شد/)).toBeInTheDocument();
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith("/login/send")).map((c) => c.body)).toEqual([{ way: "email" }]));
  });
});

describe("the code an admin gives in person", () => {
  it("needs a person and a reason, and is shown once", async () => {
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => { const r = await inner(url, init); return String(url).includes("/recover") ? new Response(JSON.stringify({ code: "01234567" }), { status: 201 }) : r; }) as unknown as typeof fetch;
    const wrap = (n: React.ReactNode) => <SessionProvider><MemoryRouter>{n}</MemoryRouter></SessionProvider>;
    const { container, rerender } = render(wrap(<RecoverCode people={[{ id: "a", name: "علی" }, { id: "b", name: "مینا" }]} />)), box = within(container);
    expect(box.getByRole("button", { name: "ساختن کد" })).toBeDisabled();
    fireEvent.change(box.getByLabelText("برای چه کسی"), { target: { value: "b" } });
    fireEvent.change(box.getByLabelText("دلیل"), { target: { value: "گوشی گم شده" } });
    fireEvent.submit(container.querySelector("form")!);
    expect(await box.findByText("۰۱۲۳۴۵۶۷")).toBeInTheDocument();
    expect(calls.at(-1)).toEqual({ path: "/api/admin/people/b/recover", body: { reason: "گوشی گم شده" } });
    fireEvent.change(box.getByLabelText("برای چه کسی"), { target: { value: "a" } });
    expect(box.queryByText("۰۱۲۳۴۵۶۷")).toBeNull();
    rerender(wrap(<RecoverCode people={[{ id: "a", name: "علی" }]} />));
    expect(box.getByText("علی")).toBeInTheDocument();
    for (const c of ["NOT_A_WORKER", "REASON_REQUIRED", "PASSWORD_LENGTH", "ACCOUNT_LOCKED"]) expect(errorText(c), c).not.toBe(errorText("NO_SUCH_CODE"));
  });
});

describe("a new number at the desk", () => {
  it("person, number and reason, then the code texted to that number; going back lets the number be corrected", async () => {
    let wrong: string | null = "WRONG_CODE";
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url); if (path === "/api/me") return new Response("{}", { status: 401 });
      calls.push({ path, body: JSON.parse(String(init?.body)) });
      if (path.endsWith("/confirm") && wrong) return new Response(JSON.stringify({ message: wrong }), { status: 400 });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const onDone = vi.fn(), { container } = render(<SessionProvider><MemoryRouter><DeskNumber onDone={onDone} people={[{ id: "a", name: "علی" }, { id: "b", name: "مینا" }]} /></MemoryRouter></SessionProvider>);
    fireEvent.change(screen.getByLabelText("برای چه کسی"), { target: { value: "b" } });
    type("شمارهٔ تازه", "۰۹۱۲۱۱۱۲۲۲۲"); type("دلیل", "سیم‌کارت گم شده"); click("فرستادن کد");
    await screen.findByRole("group", { name: "کد شمارهٔ تازه" });
    const body = { phone: "09121112222", reason: "سیم‌کارت گم شده" };
    expect(calls).toEqual([{ path: "/api/admin/people/b/number", body }]);
    expect(screen.getByLabelText("شمارهٔ تازه")).toHaveAttribute("readonly");
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })).violations.map((v) => v.id)).toEqual([]);
    fireEvent.change(screen.getByLabelText("رقم ۱ از ۶"), { target: { value: "123456" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "ثبت شماره" })).toBeEnabled()); click("ثبت شماره");
    expect(await screen.findByRole("alert")).toHaveTextContent(errorText("WRONG_CODE"));
    wrong = "MOBILE_TAKEN"; click("ثبت شماره");
    expect(await screen.findByText(/به حساب دیگری وصل است/)).toBeInTheDocument();   // back at the number: its code is spent
    click("فرستادن کد"); await screen.findByRole("group", { name: "کد شمارهٔ تازه" }); expect(onDone).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("رقم ۱ از ۶"), { target: { value: "123456" } });
    await waitFor(() => expect(screen.getByRole("button", { name: "ثبت شماره" })).toBeEnabled());
    wrong = null; click("ثبت شماره");
    expect(await screen.findByText(/^شماره عوض شد/)).toBeInTheDocument(); expect(onDone).toHaveBeenCalledOnce();
    expect(calls.at(-1)).toEqual({ path: "/api/admin/people/b/number/confirm", body: { ...body, code: "123456" } });
    for (const c of ["WRONG_CODE", "MOBILE_SAME", "MOBILE_TAKEN", "TOO_MANY_CODES", "SMS_FAILED", "FIELD_INVALID:phone"]) expect(errorText(c), c).not.toBe(errorText("NO_SUCH_CODE"));
  });
});
