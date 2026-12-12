import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { landingFor } from "../roleHome";
import { SessionProvider } from "../session";

const ME = { id: "a1", email: "admin@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true };
let urls: string[] = [];
function serve(perms: { roles: string[]; actions: string[] } | "fail") {
  urls = [];
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url);
    urls.push(u);
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    if (u.endsWith("/api/me")) return json(ME);
    if (u.endsWith("/api/me/permissions")) return perms === "fail" ? json({ error: "x" }, 500) : json(perms);
    if (u.endsWith("/api/presence/me")) return json({ available: false, onLeaveUntil: null });
    return json([]);
  }) as unknown as typeof fetch;
}
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);

describe("landingFor", () => {
  const can = (...a: string[]) => (x: string) => a.includes(x);
  it("sends each role to the page of its own job", () => {
    expect(landingFor(["md"], can("requests.view_all"))).toBe("/admin");
    expect(landingFor(["dispatcher"], can("requests.view_all", "requests.assign"))).toBe("/admin/requests");
    expect(landingFor(["quality_trust"], can("applications.view", "audit.read"))).toBe("/admin/applications");
    expect(landingFor(["product_tech"], can("audit.read", "outbox.read"))).toBe("/admin/audit");
    expect(landingFor(["billing"], can())).toBe("/admin");
  });
});

describe("after sign-in (/admin/start)", () => {
  it("a dispatcher lands on the customer requests", async () => {
    serve({ roles: ["dispatcher"], actions: ["requests.view_all", "requests.assign"] });
    show("/admin/start");
    expect(await screen.findByRole("heading", { name: "درخواست‌های مشتری" })).toBeTruthy();
  });
  it("the MD lands on the overview", async () => {
    serve({ roles: ["md"], actions: ["requests.view_all", "applications.view"] });
    show("/admin/start");
    expect(await screen.findByRole("heading", { name: "نمای کلی" })).toBeTruthy();
  });
  it("lands on the overview when the permission call fails", async () => {
    serve("fail");
    show("/admin/start");
    expect(await screen.findByRole("heading", { name: "نمای کلی" })).toBeTruthy();
  });
});

describe("overview for one role", () => {
  it("shows only the tile and asks only the queue the role may open", async () => {
    serve({ roles: ["dispatcher"], actions: ["requests.view_all", "requests.assign"] });
    show("/admin");
    await screen.findByText("درخواست مشتری بدون کارشناس");
    await waitFor(() => expect(screen.queryByText("درخواست همکاری برای بررسی")).toBeNull());
    expect(urls.some((u) => u.includes("/api/admin/applications"))).toBe(false);
    expect(urls.some((u) => u.includes("/api/admin/change-requests"))).toBe(false);
    expect(urls.some((u) => u.includes("/api/admin/leave"))).toBe(false);
  });
  it("a role without pages yet sees a short «being prepared» card", async () => {
    serve({ roles: ["billing"], actions: [] });
    show("/admin");
    expect(await screen.findByText("بخش‌های نقش تو در حال آماده‌سازی است.")).toBeTruthy();
    expect(screen.getByText("حسابداری و پرداخت")).toBeTruthy();
  });
});

describe("«نقش‌های من» on the account page", () => {
  it("lists each role with its job", async () => {
    serve({ roles: ["dispatcher", "support"], actions: ["requests.view_all"] });
    show("/admin/account");
    const card = (await screen.findByRole("heading", { name: "نقش‌های من" })).closest("section")!;
    expect(within(card).getByText("توزیع‌کننده")).toBeTruthy();
    expect(within(card).getByText("پشتیبانی")).toBeTruthy();
    expect(card.textContent).toContain("اگر بخشی در منو نیست");
  });
});
