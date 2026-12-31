import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";
import { ErrorNote } from "../components/ui";
import { ApiError } from "../api";
import { errorText } from "../fa";

const ME = { id: "a1", email: "admin@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true };
const ALL = ["requests.view_all", "requests.work", "requests.assign", "requests.cancel", "applications.view", "applications.decide", "documents.view", "people.search",
  "technicians.senior_set", "staff.manage_admins", "staff.grant_role", "settings.edit", "leave.view", "leave.decide", "change_requests.view",
  "change_requests.decide", "audit.read", "search.stats", "outbox.read"];

/** What the server says to «افزودن مدیر». */
let answer: [number, unknown] = [201, {}];
let staffRows: object[] = [];
let wallets: object[] = [];
let calls: { url: string; method: string; body?: unknown }[] = [];
function serve(perms: { admin: boolean; jobs: string[]; actions: string[] }) {
  calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (v: unknown, status = 200) => new Response(v === null ? null : JSON.stringify(v), { status });
    if (u.endsWith("/api/me")) return json(ME);
    if (u.endsWith("/api/me/permissions")) return json(perms);
    if (u.endsWith("/api/presence/me")) return json({ available: false, onLeaveUntil: null });
    if (u.endsWith("/api/admin/wallets")) return json(wallets);
    if (u.endsWith("/api/admin/admins")) return method === "POST" ? json(answer[1], answer[0]) : json(staffRows);
    return json([]);
  }) as unknown as typeof fetch;
}
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const menuLinks = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "منو" }));
  const nav = document.getElementById("adminMenu")!;
  return within(nav).getAllByRole("link").map((a) => a.textContent ?? "");
};

describe("permission-driven admin menu", () => {
  it("hides /admin/applications for a dispatcher-only user", async () => {
    serve({ admin: false, jobs: [], actions: ["requests.view_all", "requests.assign"] });
    show("/dashboard/office");
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/me/permissions"))).toBe(true));
    await waitFor(async () => {
      const nav = document.getElementById("adminMenu")!;
      expect(nav.textContent).not.toContain("درخواست‌های همکاری");
    });
    const links = await menuLinks();
    expect(links.some((t) => t.startsWith("درخواست‌های مشتری"))).toBe(true);
    expect(links.some((t) => t.startsWith("کار فنی"))).toBe(false); // needs requests.work
    expect(links.some((t) => t.startsWith("مدیرها"))).toBe(false);
    expect(links.some((t) => t.startsWith("گزارش فعالیت"))).toBe(false);
  });

  it("md sees every link as today", async () => {
    serve({ admin: true, jobs: [], actions: ALL });
    show("/dashboard/office");
    const links = await menuLinks();
    for (const t of ["نمای کلی", "درخواست‌های مشتری", "کار فنی", "درخواست‌های همکاری", "مدیرها", "گزارش فعالیت", "درخواست‌های اصلاح", "مرخصی‌ها", "اطلاعات من"])
      expect(links.some((l) => l.startsWith(t)), t).toBe(true);
  });
});

describe("«دسترسی‌ها» on «مدیرها»", () => {
  it("is hidden from staff who may not give access", async () => {
    serve({ admin: false, jobs: [], actions: ["staff.manage_admins"] });
    show("/dashboard/office/admins");
    await screen.findByRole("heading", { name: "افزودن مدیر" });
    expect(screen.queryByRole("heading", { name: "دسترسی‌ها" })).toBeNull();
    expect(calls.some((c) => c.url.endsWith("/api/admin/staff"))).toBe(false);
  });
  it("somebody just added can be given jobs without a reload", async () => {
    serve({ admin: true, jobs: [], actions: ALL });
    show("/dashboard/office/admins");
    const card = (await screen.findByRole("heading", { name: "افزودن مدیر" })).closest("form")!;
    const asked = () => calls.filter((c) => c.url.endsWith("/api/admin/staff")).length;
    await waitFor(() => expect(asked()).toBeGreaterThan(0));
    const before = asked();
    fireEvent.change(within(card).getByLabelText(/^نام/), { target: { value: "مدیر تازه" } });
    fireEvent.change(within(card).getByLabelText("ایمیل یا موبایل"), { target: { value: "new@example.test" } });
    fireEvent.click(within(card).getByRole("button", { name: "افزودن" }));
    await within(card).findByRole("status");
    await waitFor(() => expect(asked()).toBe(before + 1));
  });
  it.each(["light", "dark"])("axe finds nothing on the page (%s)", async (theme) => {
    document.documentElement.setAttribute("data-theme", theme);
    serve({ admin: true, jobs: [], actions: ALL });
    show("/dashboard/office/admins");
    await screen.findByRole("heading", { name: "دسترسی‌ها" });
    const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    document.documentElement.removeAttribute("data-theme");
  });
});

describe("policy refusal text", () => {
  it("ErrorNote shows «نمی‌توانی به خودت دسترسی بدهی.» for POLICY_DENIED:no-self-grant", () => {
    render(<ErrorNote error={new ApiError(403, "POLICY_DENIED:no-self-grant", null)} />);
    expect(screen.getByRole("alert")).toHaveTextContent("نمی‌توانی به خودت دسترسی بدهی.");
  });
  it("an unknown rule falls back to the general refusal", () => {
    render(<ErrorNote error={new ApiError(403, "POLICY_DENIED:no-rule", null)} />);
    expect(screen.getByRole("alert")).toHaveTextContent("اجازهٔ این کار را نداری.");
  });
});

describe("adding an admin", () => {
  it("asks for no password; the new admin gets a link by email", async () => {
    serve({ admin: true, jobs: [], actions: ALL });
    answer = [201, { id: "n1", name: "مدیر تازه", existing: false }];
    show("/dashboard/office/admins");
    const card = (await screen.findByRole("heading", { name: "افزودن مدیر" })).closest("form")!;
    expect(card.querySelector("input[type=password]")).toBeNull();
    fireEvent.change(within(card).getByLabelText(/^نام/), { target: { value: "مدیر تازه" } });
    fireEvent.change(within(card).getByLabelText("ایمیل یا موبایل"), { target: { value: "new@example.test" } });
    fireEvent.click(within(card).getByRole("button", { name: "افزودن" }));
    expect(await within(card).findByRole("status")).toHaveTextContent("new@example.test");
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/api/admin/admins"))?.body).toEqual({ name: "مدیر تازه", email: "new@example.test" });
  });
  const open = async () => {
    serve({ admin: true, jobs: [], actions: ALL });
    show("/dashboard/office/admins");
    const card = (await screen.findByRole("heading", { name: "افزودن مدیر" })).closest("form")!;
    return { card, send: (who: string) => { fireEvent.change(within(card).getByLabelText("ایمیل یا موبایل"), { target: { value: who } }); fireEvent.click(within(card).getByRole("button", { name: "افزودن" })); } };
  };
  it("a customer's number, in Persian digits and without a name: the same account, no word about a password link", async () => {
    const { card, send } = await open();
    answer = [201, { id: "c1", name: "سارا احمدی", existing: true }];
    send(" ۰۹۱۲۳۴۵۶۷۸۹ ");
    const said = await within(card).findByRole("status");
    expect(said).toHaveTextContent("سارا احمدی حالا همکار است");
    expect(said).not.toHaveTextContent("پیوند");
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/api/admin/admins"))?.body).toEqual({ phone: "09123456789" });
  });
  it("an incomplete account: says what is missing; the next try takes the old answer away", async () => {
    const { card, send } = await open();
    answer = [409, { message: "ACCOUNT_INCOMPLETE", missing: ["account:username", "account:email"] }];
    send("09123456789");
    expect(await within(card).findByRole("alert")).toHaveTextContent("«اطلاعات من» این‌ها را اضافه کند: نام کاربری، ایمیل تأییدشده");
    answer = [201, { id: "c1", name: "سارا احمدی", existing: true }];
    send("09123456789");
    await within(card).findByRole("status");
    expect(within(card).queryByRole("alert")).toBeNull();
  });
  it("former staff with work money left can be helped at the desk here", async () => {
    wallets = [{ technicianId: "f1", name: "همکار سابق", former: true }, { technicianId: "t1", name: "کارشناس", former: false }];
    serve({ admin: true, jobs: [], actions: [...ALL, "accounts.recover"] });
    show("/dashboard/office/admins");
    const card = (await screen.findByRole("heading", { name: "کد بازیابی حضوری" })).closest("form")!;
    expect(card).toHaveTextContent("همکار سابق");
    expect(card).not.toHaveTextContent("کارشناس");
    wallets = [];
  });
  it.each(["INVALID_INPUT", "NO_SUCH_NUMBER", "NAME_NEEDED", "TECHNICIAN_ACCOUNT", "APPLICATION_WAITS", "ALREADY_STAFF", "ACCOUNT_BLOCKED"])("%s has a text of its own, inside the form", async (code) => {
    const { card, send } = await open();
    answer = [409, { message: code }];
    send("a@example.test");
    const text = (await within(card).findByRole("alert")).textContent!;
    expect(text).not.toBe(errorText("NO_SUCH_CODE", 409));
    expect(text).not.toContain(code);
  });
  it.each([[true, "هنوز می‌تواند آن را برداشت کند"], [false, "شمارهٔ تأییدشده ندارد"]])("removing somebody (confirmed number: %s): the question says what happens to the account", async (phoneConfirmed, text) => {
    staffRows = [{ id: "s1", name: "پشتیبان سه", email: "s1@example.test", twoFactorEnabled: true, banned: false, createdAt: "2026-12-01T00:00:00Z", phoneConfirmed }];
    await open();
    fireEvent.click(await screen.findByRole("button", { name: "برداشتن دسترسی" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(text);
    staffRows = [];
  });
});
