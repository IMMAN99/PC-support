import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { mayOpen } from "../menu";
import { landingFor } from "../roleHome";
import { GRANTS } from "./perms";
import { SessionProvider } from "../session";

const ME = { id: "a1", email: "admin@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true };
let urls: string[] = [];
function serve(perms: { admin: boolean; jobs: string[]; actions: string[] } | "fail") {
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
    expect(landingFor(true, can("requests.view_all"))).toBe("/dashboard/office");
    expect(landingFor(false, can("requests.view_all", "requests.assign"))).toBe("/dashboard/office/requests");
    expect(landingFor(false, can("applications.view", "audit.read"))).toBe("/dashboard/office/applications");
    expect(landingFor(false, can("audit.read", "outbox.read"))).toBe("/dashboard/office/audit");
    expect(landingFor(false, can("requests.work"))).toBe("/dashboard/office/work");
    expect(landingFor(false, can("requests.view_all", "requests.work"))).toBe("/dashboard/office/requests");
    expect(landingFor(false, can())).toBe("/dashboard/office");
  });
});

describe("the first page after sign-in", () => {
  it.each(Object.entries(GRANTS).filter(([g]) => g !== "admin" && g !== "search.stats"))("%s: a page of that job, never an empty overview", (_g, actions) => {
    const may = (a: string) => actions.includes(a), to = landingFor(false, may);
    expect(to).not.toBe("/dashboard/office");
    expect(mayOpen(to, may)).toBe(true);
  });
});

describe("the availability switch", () => {
  it("shows only to staff who take requests", async () => {
    serve({ admin: false, jobs: [], actions: ["payments.view"] });
    const { unmount } = show("/dashboard/office");
    await waitFor(() => expect(urls).toContain("/api/me/permissions"));
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("switch", { name: "در دسترس هستم" })).toBeNull();
    expect(urls.some((u) => u.endsWith("/api/presence/me"))).toBe(false);
    unmount();
    serve({ admin: false, jobs: [], actions: ["requests.work"] });
    show("/dashboard/office");
    expect(await screen.findByRole("switch", { name: "در دسترس هستم" })).toBeTruthy();
  });
});

describe("after sign-in (/admin/start)", () => {
  it("a dispatcher lands on the customer requests", async () => {
    serve({ admin: false, jobs: [], actions: ["requests.view_all", "requests.assign"] });
    show("/dashboard/office/start");
    expect(await screen.findByRole("heading", { name: "درخواست‌های مشتری" })).toBeTruthy();
  });
  it("the MD lands on the overview", async () => {
    serve({ admin: true, jobs: [], actions: ["requests.view_all", "applications.view"] });
    show("/dashboard/office/start");
    expect(await screen.findByRole("heading", { name: "نمای کلی" })).toBeTruthy();
  });
  it("a failed permission call shows the error with a retry, no page", async () => {
    serve("fail");
    show("/dashboard/office/start");
    expect(await screen.findByRole("button", { name: "تلاش دوباره" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("overview for one role", () => {
  it("shows only the tile and asks only the queue the role may open", async () => {
    serve({ admin: false, jobs: [], actions: ["requests.view_all", "requests.assign"] });
    show("/dashboard/office");
    await screen.findByText("درخواست مشتری بدون کارشناس");
    await waitFor(() => expect(screen.queryByText("درخواست همکاری برای بررسی")).toBeNull());
    expect(urls.some((u) => u.includes("/api/admin/applications"))).toBe(false);
    expect(urls.some((u) => u.includes("/api/admin/change-requests"))).toBe(false);
    expect(urls.some((u) => u.includes("/api/admin/leave"))).toBe(false);
  });
  it("somebody without any job reads whom to ask", async () => {
    serve({ admin: false, jobs: [], actions: [] });
    show("/dashboard/office");
    expect(await screen.findByText("هنوز هیچ بخشی برایت باز نیست.")).toBeTruthy();
    expect(screen.getByText(/از مدیر کل بخواه/)).toBeTruthy();
  });
});

describe("«کارهای من» on the account page", () => {
  it("lists the jobs by department; a manager as one", async () => {
    serve({ admin: false, jobs: ["leave.view", "leave.decide", "manager:growth"], actions: ["leave.view", "leave.decide", "stats.view"] });
    show("/dashboard/my/info");
    const card = (await screen.findByRole("heading", { name: "کارهای من" })).closest("section")!;
    expect([...card.querySelectorAll("li")].map((l) => l.textContent)).toEqual(["منابع انسانی · دیدن مرخصی‌ها، تصمیم دربارهٔ مرخصی", "رشد · مدیر این بخش"]);
    expect(card.textContent).toContain("اگر بخشی در منو نیست");
  });
  it("an admin reads the level", async () => {
    serve({ admin: true, jobs: [], actions: ["requests.view_all"] });
    show("/dashboard/my/info");
    expect((await screen.findByRole("heading", { name: "کارهای من" })).closest("section")).toHaveTextContent("مدیر کل");
  });
  it("a view-only role sees an application without documents, decisions or note forms, but can set the senior level", async () => {
    const APP = { application: { id: "a1", userId: "u1", status: "approved", submittedAt: null, decidedAt: null, decisionReason: null, requestedItems: [], requestMessage: null,
      interviewAt: null, interviewOutcome: null, interviewNotes: null, notes: [] }, user: { id: "u1", name: "سارا", email: "t@example.test", emailVerified: true, phoneNumber: null, phoneNumberVerified: false, isSenior: false },
      profile: null, documents: [], declarations: [], missing: [], requestableItems: [] };
    serve({ admin: false, jobs: [], actions: ["applications.view", "technicians.senior_set"] });
    const plain = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string) => String(url) === "/api/admin/applications/a1" ? new Response(JSON.stringify(APP)) : plain(url)) as unknown as typeof fetch;
    show("/dashboard/office/applications/a1");
    expect(await screen.findByRole("button", { name: "ارشد کردن" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "تعلیق" })).toBeNull());
    for (const name of ["لغو همکاری", "ثبت مصاحبه", "افزودن یادداشت"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByRole("heading", { name: "مدارک" })).toBeNull();
  });
});
