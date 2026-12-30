import { puzzleResponse } from "./hcPuzzle";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "../App";
import { errorText, itemLabel } from "../fa";
import { SessionProvider, type Me } from "../session";

const PHONE = "09120000001";
const NEW: Me = { id: "c1", email: `${PHONE}@customer.invalid`, name: PHONE, role: "customer", isSenior: false, twoFactorEnabled: false, username: null, displayUsername: null,
  phoneNumber: PHONE, applicationStatus: null, hasPassword: false, smsStep: false, emailConfirmed: false, nameNeeded: true };
const SARA: Me = { ...NEW, name: "سارا محمدی", nameNeeded: false };
const READY: Me = { ...SARA, username: "sara", displayUsername: "sara", hasPassword: true, email: "s@test.example", emailConfirmed: true };
const DRAFT = { status: "draft", submittedAt: null, decisionReason: null, requestedItems: [], requestMessage: null, reapplyAfter: null, contact: {}, profile: null, documents: [], missing: ["profile"], requiredDocuments: ["national_id"], declarations: [] };

type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: Me | null, routes: Record<string, Handler>, calls: { method: string; url: string; body: unknown }[], at = "";
beforeEach(() => {
  me = SARA; calls = []; routes = {};
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/human-check") return puzzleResponse();
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? (me ? [200, me] : [401, {}]) : routes[`${method} ${url}`]?.(body) ?? [404, { message: "APPLICATION_NOT_FOUND" }];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const Where = () => { const l = useLocation(); at = l.pathname + l.search; return null; };
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /><Where /></MemoryRouter></SessionProvider>);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url).map((c) => c.body);

describe("the name page after a first sign-in", () => {
  beforeEach(() => { me = NEW; routes["PATCH /api/customer/me"] = (b) => { me = { ...me!, name: b!.name as string, nameNeeded: false }; return [200, {}]; }; });

  it("comes before the page the person wanted and leads on to it; the name is enough", async () => {
    show("/dashboard/my/credits?plan=home");
    expect(await screen.findByRole("heading", { name: "خوش آمدی، یک قدم مانده" })).toBeInTheDocument();
    expect(at).toBe("/welcome?next=%2Fdashboard%2Fmy%2Fcredits%3Fplan%3Dhome");
    type("نام و نام خانوادگی", "۰۹۱۲"); click("ادامه");
    expect(await screen.findByText("نامت را با حروف بنویس.")).toBeInTheDocument();
    expect(sent("PATCH", "/api/customer/me")).toEqual([]);
    type("نام و نام خانوادگی", " سارا محمدی "); click("ادامه");
    await waitFor(() => expect(at).toBe("/dashboard/my/credits?plan=home"));
    expect(sent("PATCH", "/api/customer/me")).toEqual([{ name: "سارا محمدی" }]);
  });

  it("a sign-in that is too old for an email keeps the page they came for", async () => {
    routes["POST /api/auth/email-otp/request-email-change"] = () => [403, { code: "FRESH_SIGN_IN_REQUIRED", message: "FRESH_SIGN_IN_REQUIRED" }];
    show("/dashboard/my/credits?plan=home");
    await screen.findByRole("heading", { name: "خوش آمدی، یک قدم مانده" });
    type("نام و نام خانوادگی", "سارا محمدی"); type(/^ایمیل/, "s@test.example"); click("ادامه");
    await waitFor(() => expect(at).toBe(`/login?next=${encodeURIComponent("/dashboard/my/credits?plan=home")}`));
  });

  it("a typed email is confirmed by its code; «بعداً» skips it and the name stays", async () => {
    routes["POST /api/auth/email-otp/request-email-change"] = () => [200, { success: true }];
    routes["POST /api/auth/email-otp/change-email"] = () => [400, { code: "INVALID_OTP", message: "Invalid OTP" }];
    show("/dashboard/my");
    await screen.findByRole("heading", { name: "خوش آمدی، یک قدم مانده" });
    type("نام و نام خانوادگی", "سارا محمدی"); type(/^ایمیل/, "s@test.example"); click("ادامه");
    fireEvent.change(await screen.findByLabelText("کد ایمیل"), { target: { value: "۱۱۱۱۱۱" } }); click("تأیید ایمیل");
    await waitFor(() => expect(sent("POST", "/api/auth/email-otp/change-email")).toEqual([{ newEmail: "s@test.example", otp: "111111" }]));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(at).toContain("/welcome");
    click("بعداً");
    await waitFor(() => expect(at).toBe("/dashboard/my"));
  });

  it("never comes for somebody with a name, and the address alone leads home", async () => {
    me = SARA; show("/welcome?next=//evil.example");
    await waitFor(() => expect(at).toBe("/dashboard/my"));
  });
});

describe("joining as a technician", () => {
  it("old addresses lead to the form; a visitor signs in first and hears why", async () => {
    me = null;
    for (const path of ["/signup", "/verify", "/dashboard/apply", "/dashboard/apply?lang=fa"]) {
      const v = show(path);
      expect(await screen.findByText("برای درخواست همکاری، اول با شمارهٔ موبایلت وارد شو. اگر حساب نداری، همین‌جا ساخته می‌شود.")).toBeInTheDocument();
      expect(at).toBe(`/login?next=${encodeURIComponent(path.startsWith("/dashboard/apply") ? path : "/dashboard/apply")}`);
      expect(screen.queryByRole("link", { name: "همکاری با ما" })).toBeNull();
      v.unmount();
    }
  });

  it("the first step asks only for what is missing, then the terms; then the form opens", async () => {
    me = { ...SARA, username: "sara", displayUsername: "sara" };
    routes["POST /api/account/password"] = () => { me = { ...me!, hasPassword: true }; return [204]; };
    routes["POST /api/auth/email-otp/request-email-change"] = () => [200, { success: true }];
    routes["POST /api/auth/email-otp/change-email"] = () => { me = READY; return [200, {}]; };
    routes["POST /api/applications/me/start"] = () => { me = { ...READY, applicationStatus: "draft" }; routes["GET /api/applications/me"] = () => [200, DRAFT]; return [201, { status: "draft" }]; };
    show("/dashboard/apply");
    const card = within((await screen.findByRole("heading", { name: "حساب کاری" })).closest("section")!);
    expect(card.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["رمز عبور", "ایمیل"]);
    expect(card.queryByText(/اختیاری/)).toBeNull();
    expect(card.queryByRole("button", { name: "انصراف" })).toBeNull();
    expect(screen.getByRole("button", { name: "شروع درخواست" })).toBeDisabled();
    type("رمز جدید", "a-long-password-1"); type("تکرار رمز جدید", "a-long-password-1"); click("ذخیرهٔ رمز");
    expect(await screen.findByText(/رمز ذخیره شد/)).toBeInTheDocument();
    type("ایمیل جدید", "s@test.example"); click("ارسال کد");
    fireEvent.change(await screen.findByLabelText("کد ایمیل"), { target: { value: "123456" } }); click("تأیید ایمیل");
    await screen.findByText("ایمیل ثبت شد.");
    expect(screen.getByRole("link", { name: "شرایط همکاری کارشناس‌ها" })).toHaveAttribute("href", "/policy/terms");
    expect(screen.getByRole("link", { name: "اطلاعیهٔ حریم خصوصی" })).toHaveAttribute("href", "/policy/privacy");
    fireEvent.click(screen.getByRole("checkbox", { name: /شرایط همکاری/ }));
    expect(screen.getByRole("button", { name: "شروع درخواست" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /حریم خصوصی/ })); click("شروع درخواست");
    expect(await screen.findByRole("heading", { name: /پروفایل کاری/ })).toBeInTheDocument();
    expect(sent("POST", "/api/applications/me/start")).toEqual([{ acceptTerms: true, acceptPrivacy: true }]);
    expect(screen.getAllByRole("link", { name: "درخواست همکاری", hidden: true })[0]).toHaveAttribute("href", "/dashboard/apply");
  });

  it("a piece that went missing later is asked again inside the form", async () => {
    me = { ...READY, email: NEW.email, emailConfirmed: false, applicationStatus: "draft" };
    routes["GET /api/applications/me"] = () => [200, { ...DRAFT, missing: ["account:email", "profile"] }];
    show("/dashboard/apply");
    expect(within((await screen.findByRole("heading", { name: "حساب کاری" })).closest("section")!).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["ایمیل"]);
    expect(screen.getByText("ایمیل تأییدشده")).toBeInTheDocument();
  });

  it("sending asks for the password when this sign-in had only an SMS code", async () => {
    me = { ...READY, applicationStatus: "draft" };
    routes["GET /api/applications/me"] = () => [200, { ...DRAFT, missing: [] }];
    routes["POST /api/applications/me/submit"] = (b) => (b?.password ? [200, { status: "submitted" }] : [403, { message: "PASSWORD_NEEDED" }]);
    show("/dashboard/apply");
    fireEvent.click(await screen.findByRole("button", { name: "ارسال درخواست" }));
    fireEvent.change(await screen.findByLabelText("برای فرستادن درخواست، رمزت را بنویس."), { target: { value: "pw" } });
    click("ارسال درخواست");
    await waitFor(() => expect(sent("POST", "/api/applications/me/submit")).toEqual([{}, { password: "pw" }]));
  });

  it("office staff get a plain message; a customer without an application has no such link in the menu", async () => {
    me = { ...READY, role: "admin" };
    const first = show("/dashboard/apply");
    expect(await screen.findByText("با حساب کارمند نمی‌شود درخواست همکاری فرستاد.")).toBeInTheDocument();
    first.unmount();
    me = SARA; show("/dashboard/my");
    await screen.findAllByRole("link", { name: "اطلاعات من", hidden: true });
    expect(screen.queryByRole("link", { name: "درخواست همکاری", hidden: true })).toBeNull();
  });

  it("new codes and items have their own texts", () => {
    for (const c of ["PASSWORD_NEEDED", "NAME_LOCKED", "ACCOUNT_INCOMPLETE", "APPLICATION_EXISTS", "STAFF_ACCOUNT"]) expect(errorText(c), c).not.toBe(errorText("NO_SUCH_CODE"));
    for (const i of ["name", "username", "password", "email", "mobile"]) expect(itemLabel(`account:${i}`)).not.toContain("account");
  });
});
