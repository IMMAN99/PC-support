import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";
import { GROUPS } from "../pages/AdminSettings";
import load from "../../../backend/src/policy/load.ts?raw";

const num = (value: number, over = {}) => ({ value, normal: value, min: 0, max: 100, by: null, at: null, ...over });
let lines: Record<string, object>, calls: { url: string; method: string; body?: unknown }[], actions: string[], answer: () => [number, unknown];
beforeEach(() => {
  calls = []; actions = ["settings.edit", "audit.read"]; answer = () => [204, null];
  lines = { "pay.share_percent": num(70), "limits.refund_credits": num(60, { normal: 45, max: 2_000_000_000, by: "مینا", at: "2026-12-30T08:00:00Z" }), "pay.night_from_hour": num(22, { max: 23 }),
    "separation.strict": { value: false, normal: false, by: null, at: null }, "cashout.sources": { value: ["refund"], normal: ["refund"], by: null, at: null } };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined, json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s });
    calls.push({ url: String(url), method, body });
    if (url === "/api/me") return json({ id: "m1", email: "m@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true });
    if (url === "/api/me/permissions") return json({ admin: true, jobs: [], actions });
    if (url === "/api/admin/settings/details") return json(lines);
    if (method === "PUT") { const [s, v] = answer(); return new Response(v ? JSON.stringify(v) : null, { status: s }); }
    return json({});
  }) as unknown as typeof fetch;
});
const show = (at = "/dashboard/office/settings") => render(<SessionProvider><MemoryRouter initialEntries={[at]}><App /></MemoryRouter></SessionProvider>);
const row = async (name: string) => within((await screen.findByRole("heading", { level: 3, name })).closest("li")!);
const type = (r: ReturnType<typeof within>, label: RegExp | string, value: string) => fireEvent.change(r.getByLabelText(label), { target: { value } });
const press = (r: ReturnType<typeof within>, name: string) => fireEvent.click(r.getByRole("button", { name }));
const puts = () => calls.filter((c) => c.method === "PUT");

describe("the settings page", () => {
  it("has words for every setting of the server but those with a page of their own", () => {
    const server = [...load.slice(load.indexOf("SETTING_KEYS = {"), load.indexOf("} as const;\nexport type SettingKey")).matchAll(/^ {2}"?([\w.]+)"?: \{/gm)].map((m) => m[1]).filter((k) => !["stage", "credits.toman", "office.closed_days"].includes(k));
    expect(server.length).toBeGreaterThan(20);
    expect(GROUPS.flatMap(([, keys]) => Object.keys(keys)).sort()).toEqual(server.sort());
  });

  it("shows value, range, normal value and the last change, in groups; links to the two settings that live elsewhere", async () => {
    show();
    const limit = await row("سقف برگشت اعتبار");
    expect(limit.getByText("۶۰ اعتبار")).toBeTruthy();
    expect(limit.getByText("مجاز: از ۰ به بالا · معمول: ۴۵ اعتبار")).toBeTruthy();
    expect(limit.getByText(/^آخرین تغییر: مینا، /)).toBeTruthy();
    const share = await row("سهم کارشناس");
    expect(share.getByText("مجاز: ۰ تا ۱۰۰ · معمول: ۷۰٪")).toBeTruthy();
    expect(share.getByText("تا حالا عوض نشده")).toBeTruthy();
    expect((await row("شروع شب")).getByText("ساعت ۲۲")).toBeTruthy();
    expect((await row("اعتبار قابل برداشت")).getByText("اعتبار برگشتی")).toBeTruthy();
    expect(screen.getByRole("link", { name: "خدمات و قیمت اعتبار", hidden: false }).getAttribute("href")).toBe("/dashboard/office/prices");
  });

  it("asks for a reason, puts old and new side by side, and sends what the screen showed; no number outside the range", async () => {
    show();
    const r = await row("سهم کارشناس"), go = () => r.getByRole("button", { name: "ادامه" }) as HTMLButtonElement;
    press(r, "تغییر سهم کارشناس");
    type(r, /مقدار تازه/, "۶۵"); expect(go().disabled).toBe(true);
    type(r, "دلیل", "قرارداد تازه"); expect(go().disabled).toBe(false);
    for (const v of ["۱۰۱", "۷۰", "", "x"]) { type(r, /مقدار تازه/, v); expect(go().disabled, v).toBe(true); }
    type(r, /مقدار تازه/, "۶۵"); fireEvent.click(go());
    expect(r.getByRole("alert").textContent).toContain("الان۷۰٪بعد از تغییر۶۵٪");
    expect(puts()).toEqual([]);
    type(r, "دلیل", "قرارداد تازهٔ دی"); expect(r.queryByRole("alert")).toBeNull();   // changed: asked again
    fireEvent.click(go()); lines["pay.share_percent"] = num(65, { normal: 70, by: "مدیر", at: "2027-01-01T08:00:00Z" }); press(r, "تأیید و ذخیره");
    expect(await r.findByText("۶۵٪")).toBeTruthy();
    expect(r.getByText("ذخیره شد.").getAttribute("role")).toBe("status");
    expect(document.activeElement).toBe(r.getByRole("button", { name: "تغییر سهم کارشناس" }));
    expect(puts()).toEqual([{ url: "/api/admin/settings/pay.share_percent", method: "PUT", body: { value: 65, was: 70, reason: "قرارداد تازهٔ دی" } }]);
  });

  it("somebody was faster: the new value shows, the form stays, and it must be confirmed again", async () => {
    show();
    const r = await row("سهم کارشناس");
    press(r, "تغییر سهم کارشناس"); type(r, /مقدار تازه/, "60"); type(r, "دلیل", "قرارداد"); press(r, "ادامه");
    answer = () => [409, { message: "SETTING_CHANGED" }]; lines["pay.share_percent"] = num(68);
    press(r, "تأیید و ذخیره");
    expect(await r.findByText("این تنظیم همین حالا عوض شد؛ مقدار تازه را ببین و دوباره تصمیم بگیر.")).toBeTruthy();
    expect(await r.findByText("۶۸٪", { selector: "strong" })).toBeTruthy();
    expect(r.queryByRole("button", { name: "تأیید و ذخیره" })).toBeNull();
    answer = () => [204, null]; press(r, "ادامه"); press(r, "تأیید و ذخیره");
    await waitFor(() => expect(puts().at(-1)?.body).toEqual({ value: 60, was: 68, reason: "قرارداد" }));
  });

  it("switches and lists: on/off, and at least one kind of credit", async () => {
    show();
    const s = await row("جدا بودن کارهای کنترلی");
    press(s, "تغییر جدا بودن کارهای کنترلی"); type(s, "مقدار تازه", "true"); type(s, "دلیل", "کنترل بیشتر"); press(s, "ادامه"); press(s, "تأیید و ذخیره");
    await waitFor(() => expect(puts().at(-1)?.body).toEqual({ value: true, was: false, reason: "کنترل بیشتر" }));
    const c = await row("اعتبار قابل برداشت");
    press(c, "تغییر اعتبار قابل برداشت"); type(c, "دلیل", "خرید هم"); fireEvent.click(c.getByLabelText("اعتبار برگشتی"));
    expect((c.getByRole("button", { name: "ادامه" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(c.getByLabelText("اعتبار خریداری‌شده")); fireEvent.click(c.getByLabelText("اعتبار برگشتی")); press(c, "ادامه"); press(c, "تأیید و ذخیره");
    await waitFor(() => expect(puts().at(-1)?.body).toEqual({ value: ["refund", "purchase"], was: ["refund"], reason: "خرید هم" }));
  });

  it("takes an amount as the page shows it, and no half-written one", async () => {
    lines = { "pay.min_withdrawal_toman": num(400_000, { max: 2_000_000_000 }) }; show();
    const r = await row("کمترین برداشت"), go = () => r.getByRole("button", { name: "ادامه" }) as HTMLButtonElement;
    press(r, "تغییر کمترین برداشت"); type(r, "دلیل", "تورم");
    for (const v of ["۵۰۰٬۰۰", "5,00", "۱٬۵", "500000,"]) { type(r, /مقدار تازه/, v); expect(go().disabled, v).toBe(true); }
    for (const v of ["۵۰۰٬۰۰۰", "500,000", "۵۰۰،۰۰۰", "500000"]) { type(r, /مقدار تازه/, v); expect(go().disabled, v).toBe(false); }
    type(r, /مقدار تازه/, "۵۰۰٬۰۰۰"); fireEvent.click(go()); press(r, "تأیید و ذخیره");
    await waitFor(() => expect(puts().at(-1)?.body).toEqual({ value: 500_000, was: 400_000, reason: "تورم" }));
  });

  it("warns where money or an agreement of today changes too", async () => {
    lines = Object.fromEntries(["jobs.dispute_hours", "urgent.fee_credits", "jobs.welcome_off_percent", "jobs.welcome_max_credits"].map((k) => [k, num(48)])); show();
    const warning = async (name: string) => (await row(name)).getByText(/پول یا قرارِ الان را هم عوض می‌کند/).closest("p")!.textContent;
    expect(await warning("مهلت اعتراض")).toContain("کارهای قدیمی که مستقیم به کارشناس پرداخت شده‌اند دوباره برای اعتراض باز می‌شوند");
    expect(await warning("هزینهٔ درخواست فوری")).toContain("هزینهٔ تازه از اعتبار مشتری نگه داشته می‌شود");
    for (const name of ["تخفیف اولین درخواست", "سقف تخفیف اولین درخواست"]) expect(await warning(name)).toContain("دوباره منتظر جواب او بماند");
  });

  it("only for those who may change settings", async () => {
    actions = ["audit.read"]; show();
    expect(await screen.findByText("به این بخش دسترسی نداری.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "تنظیمات" })).toBeNull();
    expect(calls.some((x) => x.url.includes("settings"))).toBe(false);
  });
});
