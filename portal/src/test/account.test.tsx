import { puzzleResponse } from "./hcPuzzle";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider, type Me } from "../session";
import { act } from "react";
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
    if (String(url) === "/api/human-check") return puzzleResponse();
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [404, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});

const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);
/** DES-15: the four security sections show their value; «ویرایش» opens one form at a time. */
const openEdit = async (what: string) => { fireEvent.click(await screen.findByRole("button", { name: `ویرایش ${what}` })); };
const headings = () => screen.getAllByRole("heading").map((h) => h.textContent);

describe("account page", () => {
  it("technician: name read-only with the change-request hint, then the sign-in card", async () => {
    show("/dashboard/my/info");
    expect(await screen.findByRole("heading", { name: "اطلاعات من" })).toBeInTheDocument();
    expect(screen.getByText("سارا محمدی", { selector: "main *" })).toBeInTheDocument();
    expect(screen.getByText(/برای اصلاح نام درخواست اصلاح بفرست/)).toBeInTheDocument();
    expect(headings()).toEqual(["اطلاعات من", "نام", "ورود و امنیت", "نام کاربری", "رمز عبور", "مرحلهٔ دوم ورود", "ایمیل", "موبایل", "پروفایل کاری", "درخواست اصلاح"]);
    expect(screen.getByText("Sara_M")).toBeInTheDocument();
    expect(screen.getByText("tech@test.example")).toBeInTheDocument();
    expect(screen.getByText("۰۹۱۲۰۰۰۰۰۰۱")).toBeInTheDocument();
  });

  it("admin: same sections, no change-request hint, no work profile", async () => {
    me = ADMIN;
    show("/dashboard/my/info");
    expect(await screen.findByRole("heading", { name: "اطلاعات من" })).toBeInTheDocument();
    expect(headings()).toEqual(["اطلاعات من", "نام", "ورود و امنیت", "نام کاربری", "رمز عبور", "مرحلهٔ دوم ورود", "ایمیل", "موبایل"]);
    expect(screen.queryByText(/درخواست اصلاح/)).toBeNull();
  });

  it("username: sends the typed form as username and display form", async () => {
    routes["POST /api/auth/update-user"] = () => [200, { status: true }];
    show("/dashboard/my/info");
    await openEdit("نام کاربری");
    fireEvent.change(screen.getByLabelText("نام کاربری"), { target: { value: " New_Name " } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ نام کاربری" }));
    await waitFor(() => expect(sent("POST", "/api/auth/update-user")).toHaveLength(1));
    expect(sent("POST", "/api/auth/update-user")[0].body).toEqual({ username: "New_Name", displayUsername: "New_Name" });
  });

  it("email: a sign-in by SMS alone is asked for the password, and it goes with both steps", async () => {
    routes["POST /api/auth/email-otp/request-email-change"] = (b) => ((b as { password?: string }).password ? [200, { success: true }] : [403, { code: "PASSWORD_FOR_EMAIL", message: "PASSWORD_FOR_EMAIL" }]);
    routes["POST /api/auth/email-otp/change-email"] = () => [200, { success: true }];
    show("/dashboard/my/info");
    await openEdit("ایمیل");
    fireEvent.change(await screen.findByLabelText("ایمیل جدید"), { target: { value: "new@test.example" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
    fireEvent.change(await screen.findByLabelText("برای ثبت ایمیل تازه، رمزت را بنویس."), { target: { value: "my-long-password" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
    fireEvent.change(await screen.findByLabelText("کد ایمیل"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید ایمیل" }));
    expect(await screen.findByText("ایمیل عوض شد.")).toBeInTheDocument();
    expect(sent("POST", "/api/auth/email-otp/change-email")[0].body).toEqual({ newEmail: "new@test.example", otp: "123456", password: "my-long-password" });
  });

  it("email: «ارسال کد» then the code field; the code goes in Latin digits", async () => {
    routes["POST /api/auth/email-otp/request-email-change"] = () => [200, { success: true }];
    routes["POST /api/auth/email-otp/change-email"] = () => [200, { success: true }];
    show("/dashboard/my/info");
    await openEdit("ایمیل");
    fireEvent.change(await screen.findByLabelText("ایمیل جدید"), { target: { value: " New@Test.example " } });
    expect(screen.queryByLabelText("کد ایمیل")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
    fireEvent.change(await screen.findByLabelText("کد ایمیل"), { target: { value: "۱۲۳۴۵۶" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید ایمیل" }));
    expect(await screen.findByText("ایمیل عوض شد.")).toBeInTheDocument();
    expect(sent("POST", "/api/auth/email-otp/request-email-change")[0].body).toEqual({ newEmail: "New@Test.example" });
    expect(sent("POST", "/api/auth/email-otp/change-email")[0].body).toEqual({ newEmail: "New@Test.example", otp: "123456" });
  });

  it("email: a wrong code is explained in Persian", async () => {
    routes["POST /api/auth/email-otp/request-email-change"] = () => [200, { success: true }];
    routes["POST /api/auth/email-otp/change-email"] = () => [400, { code: "INVALID_OTP", message: "Invalid OTP" }];
    show("/dashboard/my/info");
    await openEdit("ایمیل");
    fireEvent.change(await screen.findByLabelText("ایمیل جدید"), { target: { value: "new@test.example" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
    fireEvent.change(await screen.findByLabelText("کد ایمیل"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید ایمیل" }));
    expect(await screen.findByText("کد درست نیست.")).toBeInTheDocument();
  });

  it("mobile: code to the new number, verified with updatePhoneNumber", async () => {
    routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }];
    routes["POST /api/auth/phone-number/verify"] = () => [200, { status: true }];
    show("/dashboard/my/info");
    await openEdit("موبایل");
    fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل جدید"), { target: { value: "۰۹۱۲۰۰۰۰۰۰۲" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
    fireEvent.change(await screen.findByLabelText("کد پیامک"), { target: { value: "۶۵۴۳۲۱" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید شماره" }));
    expect(await screen.findByText("شمارهٔ موبایل عوض شد. از بقیهٔ دستگاه‌ها خارج شدی.")).toBeInTheDocument();
    expect(sent("POST", "/api/auth/phone-number/send-otp")[0].body).toEqual({ phoneNumber: "09120000002" });
    expect(sent("POST", "/api/auth/phone-number/verify")[0].body).toEqual({ phoneNumber: "09120000002", code: "654321", updatePhoneNumber: true });
  });

  it("a stale session (FRESH_SIGN_IN_REQUIRED) sends the user to sign in again; lock text exists (audit F-02)", async () => {
    expect(errorText("FRESH_SIGN_IN_REQUIRED", 403)).toBe("برای این تغییر دوباره وارد شو.");
    expect(errorText("ACCOUNT_LOCKED", 429)).toBe("به‌خاطر چند تلاش ناموفق، این حساب دست‌کم ۱۵ دقیقه قفل شد.");
    routes["POST /api/auth/update-user"] = () => [403, { code: "FRESH_SIGN_IN_REQUIRED", message: "FRESH_SIGN_IN_REQUIRED" }];
    routes["POST /api/auth/sign-out"] = () => [200, {}];
    show("/dashboard/my/info");
    await openEdit("نام کاربری");
    fireEvent.change(screen.getByLabelText("نام کاربری"), { target: { value: "New_Name" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ نام کاربری" }));
    await waitFor(() => expect(sent("POST", "/api/auth/sign-out")).toHaveLength(1));
    me = null as unknown as Me; // the server no longer knows this session
    expect(await screen.findByLabelText("شمارهٔ موبایل، نام کاربری یا ایمیل")).toBeInTheDocument();
  });

  const HINT = "کد نرسید؟ اگر این شماره قبلاً در سایت ثبت شده، با پشتیبانی تماس بگیر.";
  const CONTACT = { name: "سارا", email: "tech@test.example", emailVerified: true, phoneNumber: null, phoneNumberVerified: false };
  // the empty act first flushes the hint's mount effect, which starts its timer
  const afterMinutes = async (m: number) => { await act(async () => {}); await act(async () => { vi.advanceTimersByTime(m * 60_000); }); };

  it("mobile: a number another account owns is explained, not the generic line", async () => {
    routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }];
    routes["POST /api/auth/phone-number/verify"] = () => [400, { code: "MOBILE_TAKEN", message: "MOBILE_TAKEN" }];
    expect(errorText("MOBILE_TAKEN", 400)).toBe("این شماره به حساب دیگری وصل است. اگر مال توست، با پشتیبانی تماس بگیر.");
    show("/dashboard/my/info");
    await openEdit("موبایل");
    fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل جدید"), { target: { value: "09120000002" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
    fireEvent.change(await screen.findByLabelText("کد پیامک"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید شماره" }));
    expect(await screen.findByText(errorText("MOBILE_TAKEN", 400))).toBeInTheDocument();
  });

  describe("«کد نرسید؟» hint after 2 minutes", () => {
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
    afterEach(() => { vi.useRealTimers(); });

    it("account mobile: not before 2 minutes, shown after, gone once the number is verified", async () => {
      routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }];
      routes["POST /api/auth/phone-number/verify"] = () => [200, { status: true }];
      show("/dashboard/my/info");
      await openEdit("موبایل");
      fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل جدید"), { target: { value: "09120000002" } });
      fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
      await screen.findByLabelText("کد پیامک");
      await afterMinutes(1.9);
      expect(screen.queryByText(HINT)).toBeNull();
      await afterMinutes(0.2);
      expect(screen.getByText(HINT)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("کد پیامک"), { target: { value: "654321" } });
      fireEvent.click(screen.getByRole("button", { name: "تأیید شماره" }));
      expect(await screen.findByText("شمارهٔ موبایل عوض شد. از بقیهٔ دستگاه‌ها خارج شدی.")).toBeInTheDocument();
      expect(screen.queryByText(HINT)).toBeNull();
      await afterMinutes(5);
      expect(screen.queryByText(HINT)).toBeNull();
    });

    it("account mobile: a new send restarts the 2 minutes", async () => {
      routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }];
      show("/dashboard/my/info");
      await openEdit("موبایل");
      const send = async () => {
        fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل جدید"), { target: { value: "09120000002" } });
        fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
        await screen.findByLabelText("کد پیامک");
      };
      await send();
      await afterMinutes(1.5);
      fireEvent.click(screen.getByRole("button", { name: "شمارهٔ دیگر" }));
      await send();
      await afterMinutes(1.5);
      expect(screen.queryByText(HINT)).toBeNull();
      await afterMinutes(0.6);
      expect(screen.getByText(HINT)).toBeInTheDocument();
    });

    it("onboarding verify: not before 2 minutes, shown after", async () => {
      routes["GET /api/applications/me"] = () => [200, { status: "contact_unverified", contact: CONTACT }];
      routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }];
      me = { ...me!, applicationStatus: "contact_unverified", phoneNumber: null, emailConfirmed: true }; show("/dashboard/apply");
      fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل"), { target: { value: "09120000002" } });
      fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
      await screen.findByLabelText("کد پیامک");
      await afterMinutes(1.9);
      expect(screen.queryByText(HINT)).toBeNull();
      await afterMinutes(0.2);
      expect(screen.getByText(HINT)).toBeInTheDocument();
    });

    it("onboarding verify: after a successful verification the hint is gone", async () => {
      routes["GET /api/applications/me"] = () => [200, { status: "contact_unverified", contact: CONTACT }];
      routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }];
      routes["POST /api/auth/phone-number/verify"] = () => { me = { ...me!, phoneNumber: "09120000002" }; routes["GET /api/applications/me"] = () => [200, { status: "contact_unverified", missing: [], contact: { ...CONTACT, phoneNumberVerified: true } }]; return [200, { status: true }]; };
      me = { ...me!, applicationStatus: "contact_unverified", phoneNumber: null, emailConfirmed: true }; show("/dashboard/apply");
      fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل"), { target: { value: "09120000002" } });
      fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
      fireEvent.change(await screen.findByLabelText("کد پیامک"), { target: { value: "654321" } });
      fireEvent.click(screen.getByRole("button", { name: "تأیید شماره" }));
      await waitFor(() => expect(sent("POST", "/api/auth/phone-number/verify")).toHaveLength(1));
      await afterMinutes(5);
      expect(screen.queryByText(HINT)).toBeNull();
    });
  });

  it("password: current, new (12–128) and a matching repeat; wrong current password is explained", async () => {
    routes["POST /api/auth/change-password"] = (b) => (b?.currentPassword === "old-password-123"
      ? [200, { token: "t", user: {} }] : [400, { code: "INVALID_PASSWORD", message: "Invalid password" }]);
    show("/dashboard/my/info");
    await openEdit("رمز عبور");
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

  describe("work profile", () => {
    const ACCOUNT = { profile: { skills: ["printers"], tools: ["anydesk"], onSite: false, serviceArea: null, preferredHours: null }, changeRequests: [] };

    it("approved technician: loads the five fields and saves only those keys", async () => {
      routes["GET /api/technician/account"] = () => [200, ACCOUNT];
      routes["PUT /api/technician/profile"] = () => [200, {}];
      show("/dashboard/my/info");
      const printers = await screen.findByLabelText("چاپگر");
      expect(printers).toBeChecked();
      expect(screen.getByLabelText("AnyDesk")).toBeChecked();
      expect(screen.getByLabelText("شبکه و وای‌فای")).not.toBeChecked();
      expect(screen.queryByLabelText(/محدودهٔ کار حضوری/)).toBeNull();
      expect(screen.queryByLabelText(/چند سال سابقه/)).toBeNull();

      fireEvent.click(screen.getByLabelText("شبکه و وای‌فای"));
      fireEvent.click(screen.getByLabelText("درسان‌دسک"));
      fireEvent.click(screen.getByLabelText(/برای کار حضوری/));
      fireEvent.change(screen.getByLabelText(/محدودهٔ کار حضوری/), { target: { value: " تهران، ونک " } });
      fireEvent.change(screen.getByLabelText(/ساعت‌هایی که معمولاً/), { target: { value: "عصرها" } });
      fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ پروفایل کاری" }));
      expect(await screen.findByText("ذخیره شد.")).toBeInTheDocument();
      expect(sent("PUT", "/api/technician/profile")[0].body).toEqual({
        skills: ["printers", "network_wifi"], tools: ["anydesk", "dorsandesk"], onSite: true, serviceArea: "تهران، ونک", preferredHours: "عصرها",
      });
    });

    it("unticking on-site sends serviceArea null", async () => {
      routes["GET /api/technician/account"] = () => [200, { ...ACCOUNT, profile: { ...ACCOUNT.profile, onSite: true, serviceArea: "تهران" } }];
      routes["PUT /api/technician/profile"] = () => [200, {}];
      show("/dashboard/my/info");
      expect(await screen.findByLabelText(/محدودهٔ کار حضوری/)).toHaveValue("تهران");
      fireEvent.click(screen.getByLabelText(/برای کار حضوری/));
      fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ پروفایل کاری" }));
      await screen.findByText("ذخیره شد.");
      expect(sent("PUT", "/api/technician/profile")[0].body).toMatchObject({ onSite: false, serviceArea: null });
    });

    it("pending technician and admin: no work profile and no request for it", async () => {
      me = { ...TECH, applicationStatus: "submitted" };
      show("/dashboard/my/info");
      expect(await screen.findByRole("heading", { name: "اطلاعات من" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "پروفایل کاری" })).toBeNull();
      expect(calls.filter((c) => c.url === "/api/technician/account")).toHaveLength(0);
    });

    it("a refused save is explained in Persian", async () => {
      routes["GET /api/technician/account"] = () => [200, ACCOUNT];
      routes["PUT /api/technician/profile"] = () => [400, { message: "SERVICE_AREA_REQUIRED" }];
      show("/dashboard/my/info");
      fireEvent.click(await screen.findByRole("button", { name: "ذخیرهٔ پروفایل کاری" }));
      expect(await screen.findByText("برای کار حضوری، محدودهٔ کار را بنویس.")).toBeInTheDocument();
    });
  });

  it("error texts for the account endpoints", () => {
    for (const code of ["PROFILE_NOT_FOUND", "FIELD_NOT_EDITABLE", "INVALID_ON_SITE"]) expect(errorText(code)).not.toBe(errorText("NO_SUCH_CODE"));
    expect(errorText("OPEN_REQUEST_LIMIT", 429)).toBe("هم‌زمان حداکثر ۳ درخواست باز می‌توانی داشته باشی؛ بعد از پایان یکی از آن‌ها دوباره امتحان کن.");
    expect(errorText("DAILY_REQUEST_LIMIT", 429)).toBe("در ۲۴ ساعت گذشته به حداکثر تعداد درخواست رسیده‌ای؛ فردا دوباره امتحان کن.");
    expect(errorText("INVALID_PASSWORD")).toBe("رمز فعلی درست نیست.");
    expect(errorText("USERNAME_TOO_SHORT")).toBe(errorText("INVALID_USERNAME"));
    expect(errorText("USERNAME_TOO_LONG")).toBe(errorText("INVALID_USERNAME"));
  });
});

describe("F-19 mobile in Persian digits", () => {
  it("shows the saved mobile with Persian digits, left-to-right", async () => {
    show("/dashboard/my/info");
    const el = await screen.findByText("۰۹۱۲۰۰۰۰۰۰۱");
    expect(el).toHaveClass("mono");
  });
});
