import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const S = (over: Record<string, unknown>) => ({ id: "s1", name: "نصب و تنظیم آفیس", nameEn: "Office", about: null, aboutEn: null, group: "software", place: "any", credits: 30, sort: 20, active: true, ...over });
let calls: { url: string; method: string; body?: unknown }[], actions: string[], toman: number, fail: string | null;
beforeEach(() => {
  calls = []; toman = 7000; fail = null; actions = ["jobs.view", "prices.edit", "settings.edit"];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s });
    calls.push({ url: String(url), method, body });
    if (url === "/api/me") return json({ id: "m1", email: "m@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true });
    if (url === "/api/me/permissions") return json({ admin: true, jobs: [], actions });
    if (url === "/api/services") return json({ creditToman: toman, services: [] });
    if (url === "/api/admin/prices" && method === "GET") return json([S({}), S({ id: "s2", name: "تعمیر مادربرد", group: "hardware", place: "office", credits: null }), S({ id: "s3", name: "قدیمی", active: false })]);
    if (url === "/api/admin/settings/credits.toman") { if (fail) return json({ message: fail }, 400); toman = (body as { value: number }).value; return new Response(null, { status: 204 }); }
    return json({});
  }) as unknown as typeof fetch;
});
const show = () => render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/office/prices"]}><App /></MemoryRouter></SessionProvider>);
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("services and the credit price", () => {
  it("lists services by group with credits, Toman and place", async () => {
    show();
    expect(await screen.findByText("۳۰ اعتبار (۲۱۰٬۰۰۰ تومان) · از راه دور یا حضوری", { selector: "li:first-child p" })).toBeTruthy();
    expect(screen.getByText("قیمت بعد از بررسی · فقط در دفتر")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["قیمت هر اعتبار", "نرم‌افزار", "سخت‌افزار"]);
    expect(screen.getByText(/پنهان$/, { selector: "p" }).textContent).toBe("قدیمی · پنهان");
  });
  it("a new service without a fixed price", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "افزودن خدمت" }));
    type("نام خدمت", " بازیابی هارد "); type("گروه", "files"); type("کجا انجام می‌شود", "office");
    press("ذخیره");
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ name: "بازیابی هارد", nameEn: "", about: "", aboutEn: "", group: "files", place: "office", credits: null, sort: 100 }));
  });
  it("a bad amount can't be saved", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "ویرایش نصب و تنظیم آفیس" }));
    for (const v of ["0", "3001", "سی", "2.5"]) { type(/^اعتبار/, v); expect((screen.getByRole("button", { name: "ذخیره" }) as HTMLButtonElement).disabled, v).toBe(true); }
  });
  it("the credit price needs a reason and a second press after two examples", async () => {
    show();
    await screen.findByText("۷٬۰۰۰ تومان");
    const start = () => screen.getByRole("button", { name: "تغییر قیمت" }) as HTMLButtonElement;
    type(/^قیمت تازه/, "۸۰۰۰"); expect(start().disabled).toBe(true);
    type("دلیل", "تورم"); type(/^قیمت تازه/, "۸۰۵۰"); expect(start().disabled).toBe(true);
    type(/^قیمت تازه/, "۸۰۰۰"); fireEvent.click(start());
    expect(screen.getByRole("alert").textContent).toContain("قیمت هر اعتبار از ۷٬۰۰۰ به ۸٬۰۰۰ تومان عوض می‌شود. یک خدمت ۳۰ اعتباری از ۲۱۰٬۰۰۰ به ۲۴۰٬۰۰۰ تومان می‌رسد. اعتبارهای خریده‌شده عوض نمی‌شوند.");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    type(/^قیمت تازه/, "۹۰۰۰"); expect(screen.queryByRole("alert")).toBeNull();   // another number: asked again
    type(/^قیمت تازه/, "۸۰۰۰"); fireEvent.click(start()); press("تأیید و تغییر قیمت");
    expect(await screen.findByText("۸٬۰۰۰ تومان")).toBeTruthy();
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ value: 8000, reason: "تورم" });
  });
  it("without the settings right there is no price card; without the price right, no buttons", async () => {
    actions = ["jobs.view"];
    show();
    await screen.findByText("نصب و تنظیم آفیس");
    expect(screen.queryByText("قیمت هر اعتبار")).toBeNull();
    expect(screen.queryByRole("button", { name: /ویرایش|پنهان|افزودن/ })).toBeNull();
  });
});
