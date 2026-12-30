import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import axe from "axe-core";
import { App } from "../App";
import { SessionProvider } from "../session";
import { ErrorNote } from "../components/ui";
import { ApiError } from "../api";

const ME = { id: "a1", email: "admin@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true };
const ALL = ["requests.view_all", "requests.work", "requests.assign", "requests.cancel", "applications.view", "applications.decide", "documents.view", "people.search",
  "technicians.senior_set", "staff.manage_admins", "staff.grant_role", "settings.edit", "leave.view", "leave.decide", "change_requests.view",
  "change_requests.decide", "audit.read", "search.stats", "outbox.read"];
const STAFF = [{ userId: "a1", name: "مدیر", roles: ["md"] }, { userId: "a2", name: "شریک", roles: ["md", "quality_trust"] }];

let calls: { url: string; method: string; body?: unknown }[] = [];
function serve(perms: { roles: string[]; actions: string[] }, put: { status: number; body: unknown } = { status: 204, body: null }) {
  calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    calls.push({ url: u, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (v: unknown, status = 200) => new Response(v === null ? null : JSON.stringify(v), { status });
    if (u.endsWith("/api/me")) return json(ME);
    if (u.endsWith("/api/me/permissions")) return json(perms);
    if (u.endsWith("/api/presence/me")) return json({ available: false, onLeaveUntil: null });
    if (u.endsWith("/api/admin/staff")) return json(STAFF);
    if (u.includes("/api/admin/staff/") && method === "PUT") return json(put.body, put.status);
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
    serve({ roles: ["dispatcher"], actions: ["requests.view_all", "requests.assign"] });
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
    serve({ roles: ["md"], actions: ALL });
    show("/dashboard/office");
    const links = await menuLinks();
    for (const t of ["نمای کلی", "درخواست‌های مشتری", "کار فنی", "درخواست‌های همکاری", "مدیرها", "گزارش فعالیت", "درخواست‌های اصلاح", "مرخصی‌ها", "اطلاعات من"])
      expect(links.some((l) => l.startsWith(t)), t).toBe(true);
  });
});

describe("role screen on «مدیرها»", () => {
  it("saves roles with a reason", async () => {
    serve({ roles: ["md"], actions: ALL });
    show("/dashboard/office/admins");
    const card = (await screen.findByRole("heading", { name: "نقش‌ها" })).closest("form")!;
    await within(card).findByRole("option", { name: "شریک" });
    fireEvent.change(within(card).getByLabelText("نفر"), { target: { value: "a2" } });
    fireEvent.click(within(card).getByRole("checkbox", { name: "پشتیبانی" }));
    fireEvent.change(within(card).getByLabelText("دلیل"), { target: { value: "پوشش شیفت" } });
    fireEvent.click(within(card).getByRole("button", { name: "ذخیره" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT")).toBeTruthy());
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/api/admin/staff/a2/roles");
    expect(put.body).toEqual({ roles: ["md", "quality_trust", "support"], reason: "پوشش شیفت" });
  });

  it("shows the server's refusal text", async () => {
    serve({ roles: ["md"], actions: ALL }, { status: 403, body: { statusCode: 403, message: "POLICY_DENIED:strict-pairing" } });
    show("/dashboard/office/admins");
    const card = (await screen.findByRole("heading", { name: "نقش‌ها" })).closest("form")!;
    await within(card).findByRole("option", { name: "شریک" });
    fireEvent.change(within(card).getByLabelText("نفر"), { target: { value: "a2" } });
    fireEvent.click(within(card).getByRole("checkbox", { name: "مدیر عملیات" }));
    fireEvent.change(within(card).getByLabelText("دلیل"), { target: { value: "x" } });
    fireEvent.click(within(card).getByRole("button", { name: "ذخیره" }));
    expect(await within(card).findByRole("alert")).toHaveTextContent("این دو نقش نباید با یک نفر باشد.");
  });

  it("is hidden from staff who may not grant roles", async () => {
    serve({ roles: ["head_of_ops"], actions: ["staff.manage_admins"] });
    show("/dashboard/office/admins");
    await screen.findByRole("heading", { name: "مدیرها" });
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/me/permissions"))).toBe(true));
    expect(screen.queryByRole("heading", { name: "نقش‌ها" })).toBeNull();
  });

  for (const theme of ["light", "dark"]) {
    it(`has no serious or critical axe violation (${theme})`, async () => {
      document.documentElement.setAttribute("data-theme", theme);
      serve({ roles: ["md"], actions: ALL });
      show("/dashboard/office/admins");
      await screen.findByRole("heading", { name: "نقش‌ها" });
      const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
      expect(r.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
      document.documentElement.removeAttribute("data-theme");
    });
  }
});

describe("policy refusal text", () => {
  it("ErrorNote shows «نمی‌توانی به خودت نقش بدهی.» for POLICY_DENIED:no-self-grant", () => {
    render(<ErrorNote error={new ApiError(403, "POLICY_DENIED:no-self-grant", null)} />);
    expect(screen.getByRole("alert")).toHaveTextContent("نمی‌توانی به خودت نقش بدهی.");
  });
  it("an unknown rule falls back to the general refusal", () => {
    render(<ErrorNote error={new ApiError(403, "POLICY_DENIED:no-rule", null)} />);
    expect(screen.getByRole("alert")).toHaveTextContent("اجازهٔ این کار را نداری.");
  });
});

describe("adding an admin", () => {
  it("asks for no password; the new admin gets a link by email", async () => {
    serve({ roles: ["md"], actions: ALL });
    show("/dashboard/office/admins");
    const card = (await screen.findByRole("heading", { name: "افزودن مدیر" })).closest("form")!;
    expect(card.querySelector("input[type=password]")).toBeNull();
    fireEvent.change(within(card).getByLabelText("نام"), { target: { value: "مدیر تازه" } });
    fireEvent.change(within(card).getByLabelText("ایمیل"), { target: { value: "new@example.test" } });
    fireEvent.click(within(card).getByRole("button", { name: "افزودن" }));
    expect(await within(card).findByRole("status")).toHaveTextContent("new@example.test");
    expect(calls.find((c) => c.method === "POST" && c.url.endsWith("/api/admin/admins"))?.body).toEqual({ name: "مدیر تازه", email: "new@example.test" });
  });
});
