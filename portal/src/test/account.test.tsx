import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider, type Me } from "../session";
import { errorText } from "../fa";

const TECH: Me = { id: "t1", email: "tech@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
  username: "sara_m", displayUsername: "Sara_M", phoneNumber: "09120000001", applicationStatus: "approved" };
const ADMIN: Me = { ...TECH, id: "a1", name: "مدیر", role: "admin", twoFactorEnabled: true, applicationStatus: null };

type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: Me;
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];

beforeEach(() => {
  me = TECH; routes = {}; calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [404, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});

const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);
const headings = () => screen.getAllByRole("heading").map((h) => h.textContent);

describe("account page", () => {
  it("technician: name read-only with the change-request hint, then username, email, mobile and password", async () => {
    show("/technician/account");
    expect(await screen.findByRole("heading", { name: "اطلاعات من" })).toBeInTheDocument();
    expect(screen.getByText("سارا محمدی", { selector: "main *" })).toBeInTheDocument();
    expect(screen.getByText(/برای اصلاح نام درخواست اصلاح بفرست/)).toBeInTheDocument();
    expect(headings()).toEqual(["اطلاعات من", "نام", "نام کاربری", "ایمیل", "موبایل", "رمز عبور"]);
    expect(screen.getByLabelText("نام کاربری")).toHaveValue("Sara_M");
    expect(screen.getByText("tech@test.example")).toBeInTheDocument();
    expect(screen.getByText("09120000001")).toBeInTheDocument();
  });

  it("admin: same sections, no change-request hint, no work profile", async () => {
    me = ADMIN;
    show("/admin/account");
    expect(await screen.findByRole("heading", { name: "اطلاعات من" })).toBeInTheDocument();
    expect(headings()).toEqual(["اطلاعات من", "نام", "نام کاربری", "ایمیل", "موبایل", "رمز عبور"]);
    expect(screen.queryByText(/درخواست اصلاح/)).toBeNull();
  });

  it("username: sends the typed form as username and display form", async () => {
    routes["POST /api/auth/update-user"] = () => [200, { status: true }];
    show("/technician/account");
    fireEvent.change(await screen.findByLabelText("نام کاربری"), { target: { value: " New_Name " } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ نام کاربری" }));
    await waitFor(() => expect(sent("POST", "/api/auth/update-user")).toHaveLength(1));
    expect(sent("POST", "/api/auth/update-user")[0].body).toEqual({ username: "New_Name", displayUsername: "New_Name" });
  });

  it("email: «ارسال کد» then the code field; the code goes in Latin digits", async () => {
    routes["POST /api/auth/email-otp/request-email-change"] = () => [200, { success: true }];
    routes["POST /api/auth/email-otp/change-email"] = () => [200, { success: true }];
    show("/technician/account");
    fireEvent.change(await screen.findByLabelText("ایمیل جدید"), { target: { value: " New@Test.example " } });
    expect(screen.queryByLabelText("کد ایمیل")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "ارسال کد" })[0]);
    fireEvent.change(await screen.findByLabelText("کد ایمیل"), { target: { value: "۱۲۳۴۵۶" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید ایمیل" }));
    expect(await screen.findByText("ایمیل عوض شد.")).toBeInTheDocument();
    expect(sent("POST", "/api/auth/email-otp/request-email-change")[0].body).toEqual({ newEmail: "New@Test.example" });
    expect(sent("POST", "/api/auth/email-otp/change-email")[0].body).toEqual({ newEmail: "New@Test.example", otp: "123456" });
  });

  it("email: a wrong code is explained in Persian", async () => {
    routes["POST /api/auth/email-otp/request-email-change"] = () => [200, { success: true }];
    routes["POST /api/auth/email-otp/change-email"] = () => [400, { code: "INVALID_OTP", message: "Invalid OTP" }];
    show("/technician/account");
    fireEvent.change(await screen.findByLabelText("ایمیل جدید"), { target: { value: "new@test.example" } });
    fireEvent.click(screen.getAllByRole("button", { name: "ارسال کد" })[0]);
    fireEvent.change(await screen.findByLabelText("کد ایمیل"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید ایمیل" }));
    expect(await screen.findByText("کد درست نیست.")).toBeInTheDocument();
  });

  it("mobile: code to the new number, verified with updatePhoneNumber", async () => {
    routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }];
    routes["POST /api/auth/phone-number/verify"] = () => [200, { status: true }];
    show("/technician/account");
    fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل جدید"), { target: { value: "۰۹۱۲۰۰۰۰۰۰۲" } });
    fireEvent.click(screen.getAllByRole("button", { name: "ارسال کد" })[1]);
    fireEvent.change(await screen.findByLabelText("کد پیامک"), { target: { value: "۶۵۴۳۲۱" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید شماره" }));
    expect(await screen.findByText("شمارهٔ موبایل عوض شد.")).toBeInTheDocument();
    expect(sent("POST", "/api/auth/phone-number/send-otp")[0].body).toEqual({ phoneNumber: "09120000002" });
    expect(sent("POST", "/api/auth/phone-number/verify")[0].body).toEqual({ phoneNumber: "09120000002", code: "654321", updatePhoneNumber: true });
  });

  it("password: current, new (12–128) and a matching repeat; wrong current password is explained", async () => {
    routes["POST /api/auth/change-password"] = (b) => (b?.currentPassword === "old-password-123"
      ? [200, { token: "t", user: {} }] : [400, { code: "INVALID_PASSWORD", message: "Invalid password" }]);
    show("/technician/account");
    const current = await screen.findByLabelText("رمز فعلی");
    const next = screen.getByLabelText("رمز جدید");
    const repeat = screen.getByLabelText("تکرار رمز جدید");
    for (const f of [current, next, repeat]) expect(f).toBeRequired();
    expect(next).toHaveAttribute("minLength", "12");
    expect(next).toHaveAttribute("maxLength", "128");
    const save = screen.getByRole("button", { name: "تغییر رمز" });

    fireEvent.change(current, { target: { value: "old-password-123" } });
    fireEvent.change(next, { target: { value: "new-password-4567" } });
    fireEvent.change(repeat, { target: { value: "new-password-4568" } });
    fireEvent.click(save);
    expect(await screen.findByText("رمز جدید و تکرارش یکی نیستند.")).toBeInTheDocument();
    expect(sent("POST", "/api/auth/change-password")).toHaveLength(0);

    fireEvent.change(current, { target: { value: "wrong-password-1" } });
    fireEvent.change(repeat, { target: { value: "new-password-4567" } });
    fireEvent.click(save);
    expect(await screen.findByText("رمز فعلی درست نیست.")).toBeInTheDocument();

    fireEvent.change(current, { target: { value: "old-password-123" } });
    fireEvent.click(save);
    expect(await screen.findByText(/رمز عوض شد/)).toBeInTheDocument();
    expect(sent("POST", "/api/auth/change-password").at(-1)!.body).toEqual({ currentPassword: "old-password-123", newPassword: "new-password-4567" });
  });

  it("error texts for the account endpoints", () => {
    expect(errorText("INVALID_PASSWORD")).toBe("رمز فعلی درست نیست.");
    expect(errorText("CUSTOMER_EMAIL_FIXED")).toBe("ایمیل حساب مشتری عوض نمی‌شود.");
    expect(errorText("USERNAME_TOO_SHORT")).toBe(errorText("INVALID_USERNAME"));
    expect(errorText("USERNAME_TOO_LONG")).toBe(errorText("INVALID_USERNAME"));
  });
});
