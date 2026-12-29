import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import axe from "axe-core";
import { App } from "../App";
import { SessionProvider, type Me } from "../session";

vi.mock("qrcode", () => ({ default: { toDataURL: async (_u: string, o: { width: number }) => `data:image/png;base64,W${o.width}` } }));

const SECRET = "GRWXE4CYNNKHSZCQOBFHEUJXN5HE242R";
const CODES = ["zCcvb-6R2bu", "2VMYL-IhGse", "ut3IX-O6Oj4"];
const ADMIN: Me = { id: "a1", email: "a@test.example", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: false, more: true, setup: true,
  username: "adm", displayUsername: "Adm", phoneNumber: null, applicationStatus: null };

let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];
let verifyStatus: number;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  calls = []; verifyStatus = 200;
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    let out: unknown = {}; let status = 200;
    if (url === "/api/me") out = ADMIN;
    else if (url === "/api/auth/two-factor/enable") out = { totpURI: `otpauth://totp/Poshtiban:a?secret=${SECRET}&issuer=Poshtiban`, backupCodes: CODES };
    else if (url === "/api/auth/two-factor/verify-totp") { status = verifyStatus; out = status === 200 ? { status: true } : { code: "INVALID_CODE" }; }
    else status = 404;
    return new Response(JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});

const show = () => render(<SessionProvider><MemoryRouter initialEntries={["/admin/totp"]}><App /></MemoryRouter></SessionProvider>);
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
async function toStep1() {
  show();
  fireEvent.click(await screen.findByRole("button", { name: "برنامهٔ کدساز را فعال می‌کنم" }));
  fireEvent.change(await screen.findByLabelText(/رمز عبورت/), { target: { value: "pw" } });
  click("ادامه");
  await screen.findByRole("img", { name: /کد QR/ });
}
async function toStep2() { await toStep1(); click("ادامه"); await screen.findByText(CODES[0]); }
async function toStep3() { await toStep2(); fireEvent.click(screen.getByLabelText("کدها را جای امن ذخیره کردم")); click("ادامه"); await screen.findByRole("group", { name: "کد ۶ رقمی" }); }
const boxes = () => within(screen.getByRole("group", { name: "کد ۶ رقمی" })).getAllByRole("textbox") as HTMLInputElement[];
const paste = (el: Element, text: string) => fireEvent.paste(el, { clipboardData: { getData: () => text } });
async function noSeriousViolations() {
  const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
  expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
}

describe("admin two-step setup", () => {
  it("step 1: step list, QR, key in groups of four, copy", async () => {
    await toStep1();
    const items = screen.getByRole("list", { name: "قدم‌ها" }).querySelectorAll("li");
    expect([...items].map((li) => li.textContent)).toEqual(["۱اسکن", "۲کدهای پشتیبان", "۳تأیید"]);
    expect(items[0]).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("heading", { name: "این کد را با برنامهٔ Authenticator اسکن کن" })).toBeInTheDocument();
    expect(screen.queryByText(CODES[0])).not.toBeInTheDocument();
    expect(screen.getByText("GRWX E4CY NNKH SZCQ OBFH EUJX N5HE 242R")).toBeInTheDocument();
    expect(screen.getByText("اسکن نشد؟ کلید را دستی وارد کن (زمان‌محور)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "کپی" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "کپی شد" })).toBeInTheDocument());
    expect(writeText).toHaveBeenCalledWith(SECRET);
    await noSeriousViolations();
  });

  it("full screen: dialog with big QR, close focused, Escape and «بستن» close and return focus", async () => {
    await toStep1();
    const opener = screen.getByRole("button", { name: "تمام‌صفحه" });
    opener.focus(); fireEvent.click(opener);
    const dlg = await screen.findByRole("dialog");
    expect(within(dlg).getByRole("img")).toHaveAttribute("src", "data:image/png;base64,W1024");
    expect(within(dlg).getByText("با دوربین برنامهٔ Authenticator این کد را اسکن کن")).toBeInTheDocument();
    expect(within(dlg).getByRole("button", { name: "بستن" })).toHaveFocus();
    await noSeriousViolations();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    fireEvent.click(opener);
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "بستن" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it("step 2: codes, copy all, ادامه gated by the checkbox, قبلی goes back", async () => {
    await toStep2();
    for (const c of CODES) expect(screen.getByText(c)).toBeInTheDocument();
    expect(screen.getByText("با هر کدام فقط یک بار می‌توانی وارد شوی. این کدها دوباره نشان داده نمی‌شوند.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "کپی همهٔ کدها" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(CODES.join("\n")));
    expect(screen.getByRole("button", { name: "ادامه" })).toBeDisabled();
    fireEvent.click(screen.getByLabelText("کدها را جای امن ذخیره کردم"));
    expect(screen.getByRole("button", { name: "ادامه" })).toBeEnabled();
    await noSeriousViolations();
    click("قبلی");
    expect(await screen.findByRole("img", { name: /کد QR/ })).toBeInTheDocument();
  });

  it("step 3: six boxes, focus moves, paste fills, posts Latin code, error keeps boxes", async () => {
    await toStep3();
    const b = boxes();
    expect(b).toHaveLength(6);
    expect(b[0]).toHaveAttribute("inputmode", "numeric"); expect(b[0]).toHaveAttribute("dir", "ltr");
    expect(b[0]).toHaveAccessibleName("رقم ۱ از ۶");
    fireEvent.change(b[0], { target: { value: "4" } });
    expect(b[1]).toHaveFocus();
    fireEvent.keyDown(b[1], { key: "Backspace" });
    expect(b[0]).toHaveFocus();
    paste(b[0], "۴۸۱ ۲۳۹");
    expect(boxes().map((x) => x.value).join("")).toBe("481239");
    expect(screen.getByText("کد هر ۳۰ ثانیه عوض می‌شود.")).toBeInTheDocument();
    await noSeriousViolations();
    verifyStatus = 400;
    click("فعال کردن");
    expect(await screen.findByRole("alert")).toHaveTextContent("کد ورود دومرحله‌ای درست نیست.");
    expect(calls.filter((c) => c.url === "/api/auth/two-factor/verify-totp")[0].body).toEqual({ code: "481239" });
    expect(boxes().map((x) => x.value).join("")).toBe("481239");
    expect(screen.getByRole("group", { name: "کد ۶ رقمی" })).toBeInTheDocument();
  });

  it("full screen: everything behind the dialog is inert while open, not after close", async () => {
    await toStep1();
    const behind = () => [...document.body.children].filter((el) => !el.querySelector('[role="dialog"]') && el.getAttribute("role") !== "dialog");
    expect(behind().some((el) => el.hasAttribute("inert"))).toBe(false);
    click("تمام‌صفحه");
    const dlg = await screen.findByRole("dialog");
    expect(dlg.closest("[inert]")).toBeNull();
    expect(behind().length).toBeGreaterThan(0);
    expect(behind().every((el) => el.hasAttribute("inert"))).toBe(true);
    click("بستن");
    expect(behind().some((el) => el.hasAttribute("inert"))).toBe(false);
  });

  it("typing over a filled box replaces only that box", async () => {
    await toStep3();
    paste(boxes()[0], "481");
    fireEvent.change(boxes()[0], { target: { value: "45" } });
    expect(boxes().map((x) => x.value).join("|")).toBe("5|8|1|||");
  });

  it("a failed code's error does not come back after قبلی then ادامه", async () => {
    await toStep3();
    paste(boxes()[0], "481239");
    verifyStatus = 400;
    click("فعال کردن");
    await screen.findByRole("alert");
    click("قبلی"); await screen.findByText(CODES[0]);
    click("ادامه");
    await screen.findByRole("group", { name: "کد ۶ رقمی" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
