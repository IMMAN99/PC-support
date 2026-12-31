import { puzzleResponse } from "./hcPuzzle";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "../App";
import { errorText } from "../fa";
import { SessionProvider, type Me } from "../session";

vi.mock("qrcode", () => ({ default: { toDataURL: async () => "data:image/png;base64,W" } }));

const CUSTOMER: Me = { id: "c1", email: "09120000001@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false, username: null, displayUsername: null,
  phoneNumber: "09120000001", applicationStatus: null, hasPassword: false, smsStep: false, emailConfirmed: false };
const TECH: Me = { ...CUSTOMER, id: "t1", email: "t@test.example", role: "technician", applicationStatus: "approved", hasPassword: true, emailConfirmed: true };
const OWNER: Me = { ...TECH, id: "o1", role: "admin", applicationStatus: null, twoFactorEnabled: true, isOwner: true };

type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: Me, routes: Record<string, Handler>, calls: { method: string; url: string; body: unknown }[], at = "";
beforeEach(() => {
  me = CUSTOMER; calls = [];
  routes = { "GET /api/customer/me": () => [200, { name: "سارا", phone: "09120000001", contactMethod: "phone", address: null, devices: [] }],
    "GET /api/technician/account": () => [200, { profile: { skills: [], tools: [], onSite: false, serviceArea: null, preferredHours: null }, changeRequests: [] }] };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/human-check") return puzzleResponse();
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [404, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const Where = () => { const l = useLocation(); at = l.pathname + l.search; return null; };
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /><Where /></MemoryRouter></SessionProvider>);
const card = async () => within((await screen.findByRole("heading", { name: "ورود و امنیت" })).closest("section")!);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url).map((c) => c.body);

describe("«ورود و امنیت»", () => {
  it("one card for a customer: username, password, second step, email and mobile; the placeholder address is never shown", async () => {
    show("/dashboard/my/info");
    const c = await card();
    expect(c.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["نام کاربری", "رمز عبور", "مرحلهٔ دوم ورود", "ایمیل", "موبایل"]);
    expect(document.body.textContent).not.toContain("customer.invalid");
    expect(c.getByText("خاموش: فقط با کد پیامکی یا رمز وارد می‌شوی.")).toBeInTheDocument();
    expect(c.getByText("اول برای حسابت رمز بگذار.")).toBeInTheDocument();
    expect(c.queryByRole("button", { name: "ویرایش مرحلهٔ دوم ورود" })).toBeNull();
    expect(c.getByText("اختیاری؛ اگر شماره‌ات را از دست بدهی، با آن حسابت را پس می‌گیری.")).toBeInTheDocument();
  });

  it("a first password has no «رمز فعلی»; then the second step opens", async () => {
    routes["POST /api/account/password"] = () => { me = { ...me, hasPassword: true }; return [204]; };
    show("/dashboard/my/info"); await card();
    click("ویرایش رمز عبور");
    expect(screen.queryByLabelText("رمز فعلی")).toBeNull();
    type("رمز جدید", "a-long-password-1"); type("تکرار رمز جدید", "a-long-password-2"); click("ذخیرهٔ رمز");
    expect(await screen.findByText("رمز جدید و تکرارش یکی نیستند.")).toBeInTheDocument();
    type("تکرار رمز جدید", "a-long-password-1"); click("ذخیرهٔ رمز");
    expect(await screen.findByRole("button", { name: "ویرایش مرحلهٔ دوم ورود" })).toBeInTheDocument();
    expect(screen.getByText("رمز ذخیره شد. از بقیهٔ دستگاه‌ها خارج شدی.")).toBeInTheDocument();
    expect(sent("POST", "/api/account/password")).toEqual([{ password: "a-long-password-1" }]);
  });

  it("the SMS step is switched on and off", async () => {
    me = { ...CUSTOMER, hasPassword: true };
    routes["POST /api/account/sms-step"] = (b) => { me = { ...me, smsStep: b!.on as boolean }; return [204]; };
    show("/dashboard/my/info"); await card();
    click("ویرایش مرحلهٔ دوم ورود"); type("برای روشن کردن کد پیامکی، رمزت را بنویس", "pw"); click("کد پیامکی را روشن کن");
    expect(await screen.findByRole("button", { name: "کد پیامکی را خاموش کن" })).toBeInTheDocument();
    click("کد پیامکی را خاموش کن");
    expect(await screen.findByRole("button", { name: "کد پیامکی را روشن کن" })).toBeInTheDocument();
    expect(sent("POST", "/api/account/sms-step")).toEqual([{ on: true, password: "pw" }, { on: false }]);
  });

  it("former staff with work money left: the second step is on like a worker's, without a switch, and the email can't be removed", async () => {
    me = { ...CUSTOMER, hasPassword: true, email: "w@example.test", emailConfirmed: true, workWallet: true };
    show("/dashboard/my/info"); const c = await card();
    expect(c.getByText("روشن: بعد از رمز، کد پیامکی.")).toBeInTheDocument();
    click("ویرایش مرحلهٔ دوم ورود");
    expect(screen.queryByRole("button", { name: "کد پیامکی را روشن کن" })).toBeNull();
    click("ویرایش ایمیل");
    expect(await screen.findByLabelText("ایمیل جدید")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "حذف ایمیل" })).toBeNull();
  });

  it("an applicant isn't offered the SMS switch", async () => {
    me = { ...TECH, applicationStatus: "submitted" };
    show("/dashboard/my/info"); await card();
    click("ویرایش مرحلهٔ دوم ورود");
    expect(screen.queryByRole("button", { name: /کد پیامکی را/ })).toBeNull();
    expect(screen.getByRole("link", { name: "برنامهٔ کدساز را فعال می‌کنم" })).toBeInTheDocument();
  });

  it("the app is set up on its own page and leads back; a customer without a password can't open that page", async () => {
    me = { ...CUSTOMER, hasPassword: true };
    routes["POST /api/auth/two-factor/enable"] = () => [200, { totpURI: "otpauth://totp/x?secret=ABCD", backupCodes: ["a-b"] }];
    routes["POST /api/auth/two-factor/verify-totp"] = () => { me = { ...me, twoFactorEnabled: true }; return [200, {}]; };
    const first = show("/dashboard/my/info"); await card();
    click("ویرایش مرحلهٔ دوم ورود");
    fireEvent.click(screen.getByRole("link", { name: "برنامهٔ کدساز را فعال می‌کنم" }));
    fireEvent.change(await screen.findByLabelText(/رمز عبورت/), { target: { value: "pw" } }); click("ادامه");
    await screen.findByRole("heading", { name: /اسکن کن/ }); click("ادامه");
    fireEvent.click(await screen.findByLabelText("کدها را جای امن ذخیره کردم")); click("ادامه");
    fireEvent.paste(await screen.findByLabelText("رقم ۱ از ۶"), { clipboardData: { getData: () => "123456" } }); click("فعال کردن");
    await waitFor(() => expect(at).toBe("/dashboard/my/info"));
    first.unmount();
    me = CUSTOMER; show("/setup");
    await waitFor(() => expect(at).toBe("/dashboard/my/info"));
  });

  it("switching the app off asks for the password; an owner isn't offered it", async () => {
    me = { ...TECH, twoFactorEnabled: true };
    routes["POST /api/auth/two-factor/disable"] = () => [403, { code: "LAST_WAY", message: "LAST_WAY" }];
    const first = show("/dashboard/my/info"); await card();
    expect(screen.queryByRole("button", { name: /کد پیامکی را/ })).toBeNull();
    click("ویرایش مرحلهٔ دوم ورود");
    type("برای خاموش کردن برنامه، رمزت را بنویس", "pw"); click("برنامهٔ کدساز را خاموش کن");
    expect(await screen.findByText("این آخرین راه بازیابی حسابت است؛ اول راه دیگری اضافه کن.")).toBeInTheDocument();
    expect(sent("POST", "/api/auth/two-factor/disable")).toEqual([{ password: "pw" }]);
    first.unmount();
    me = OWNER; show("/dashboard/my/info"); await card();
    expect(screen.queryByRole("button", { name: "ویرایش مرحلهٔ دوم ورود" })).toBeNull();
    expect(screen.getByText(errorText("OWNER_NEEDS_APP"))).toBeInTheDocument();
  });

  it("a customer adds an email with its code and removes it after a question; a worker has no remove button", async () => {
    routes["POST /api/auth/email-otp/request-email-change"] = () => [200, { success: true }];
    routes["POST /api/auth/email-otp/change-email"] = () => { me = { ...me, email: "a@b.example", emailConfirmed: true }; return [200, {}]; };
    routes["DELETE /api/account/email"] = () => { me = CUSTOMER; return [204]; };
    const first = show("/dashboard/my/info"); await card();
    click("ویرایش ایمیل");
    type("ایمیل جدید", "a@b.example"); click("ارسال کد");
    fireEvent.change(await screen.findByLabelText("کد ایمیل"), { target: { value: "۱۲۳۴۵۶" } });
    expect(screen.queryByText(/به ایمیل فعلی‌ات خبر می‌دهیم/)).toBeNull();
    click("تأیید ایمیل");
    expect(await screen.findByText("ایمیل ثبت شد.")).toBeInTheDocument();
    click("ویرایش ایمیل"); click("حذف ایمیل");
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "حذف ایمیل" }));
    await waitFor(() => expect(sent("DELETE", "/api/account/email")).toHaveLength(1));
    expect(await screen.findByText("اختیاری؛ اگر شماره‌ات را از دست بدهی، با آن حسابت را پس می‌گیری.")).toBeInTheDocument();
    first.unmount();
    me = TECH; show("/dashboard/my/info"); await card(); click("ویرایش ایمیل");
    expect(screen.queryByRole("button", { name: "حذف ایمیل" })).toBeNull();
  });

  it("new refusals have their own texts", () => {
    for (const c of ["PASSWORD_FIRST", "PASSWORD_EXISTS", "WORKER_NEEDS_STEP", "LAST_WAY", "OWNER_APP_ONLY", "WORK_EMAIL_STAYS", "SMS_FIRST", "EMAIL_SAME", "TOO_MANY_CODES", "NO_EMAIL"]) expect(errorText(c), c).not.toBe(errorText("NO_SUCH_CODE"));
  });
});
