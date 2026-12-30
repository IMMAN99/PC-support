import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router";
import source from "../App.tsx?raw";
import { App } from "../App";
import { mayOpen, OFFICE } from "../menu";
import { SessionProvider } from "../session";
import { ACTIONS, ROLES } from "./perms";

const BASE = { id: "u1", email: "u@example.test", name: "علی رضایی", isSenior: false, twoFactorEnabled: true, username: null, displayUsername: null, phoneNumber: "09120000000", applicationStatus: null as string | null };
const REQUEST = { id: "r1", code: "PC-7K2M9Q", type: "remote", status: "new", category: "اینترنت", description: "وصل نمی‌شود", createdAt: "2026-12-30T08:00:00Z", assignee: null, hasPhone: false, events: [], publicNote: null, urgent: false, isSample: false };
let urls: string[] = [];
function serve(me: object | null, actions: string[] | "fail" | "wait" = [], more: Record<string, unknown> = {}) {
  urls = [];
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url).split("?")[0], json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    urls.push(String(url));
    if (u === "/api/me") return me ? json({ ...BASE, ...me }) : json({}, 401);
    if (u === "/api/me/permissions") return actions === "wait" ? new Promise<Response>(() => {}) : actions === "fail" ? json({}, 500) : json({ roles: ["x"], actions });
    if (u in more) return json(more[u]);
    return json([]);
  }) as unknown as typeof fetch;
}
const show = (path: string) => {
  const router = createMemoryRouter([{ path: "*", element: <App /> }], { initialEntries: [path] });
  render(<SessionProvider><RouterProvider router={router} /></SessionProvider>);
  return router;
};
const staff = { role: "admin" }, tech = { role: "technician", applicationStatus: "approved" }, customer = { role: "customer" };
const side = async () => (await waitFor(() => { const n = document.querySelector<HTMLElement>(".pv-side nav"); if (!n) throw new Error("no menu"); return n; }));
const links = (n: HTMLElement) => [...n.querySelectorAll("a")].map((a) => a.textContent!.replace(/\s*[۰-۹(].*$/, ""));
const NO = "به این بخش دسترسی نداری.";
const OWN = ["درخواست‌های من", "اعتبار من", "اطلاعات من"];

describe("the menu shows only what the person may open", () => {
  it.each([
    ["a customer", customer, OWN], ["an applicant", { ...customer, applicationStatus: "submitted" }, [...OWN, "درخواست همکاری"]],
    ["an approved technician", tech, [...OWN, "صف درخواست‌ها", "کیف پول من", "مرخصی", "وضعیت همکاری"]],
    ["a stopped technician", { ...tech, applicationStatus: "suspended" }, [...OWN, "وضعیت همکاری", "کیف پول من"]],
  ])("%s", async (_n, me, want) => {
    serve(me);
    show("/dashboard/my");
    expect(links(await side())).toEqual(want);
    expect(links(document.getElementById("adminMenu")!)).toEqual(want);   // the phone menu is the same
  });
  const pages = OFFICE.flatMap(([, p]) => p);
  it.each(pages.flatMap(([, text, needs]) => needs.map((a) => [a, text] as const)))("staff with only %s: «%s» is there, and nothing that needs more", async (action, text) => {
    serve(staff, [action]);
    show("/dashboard/my");
    const menu = await side();
    await waitFor(() => expect(links(menu)).toContain(text));
    expect(links(menu)).toEqual([...OWN, ...pages.filter(([, , n]) => n.includes(action)).map(([, t]) => t)]);
  });
  it("nothing of the office shows while the answer is on its way", async () => {
    serve(staff, "wait");
    show("/dashboard/my");
    expect(links(await side())).toEqual(OWN);
  });
});

describe("a page opens only for those who may", () => {
  it.each(OFFICE.flatMap(([, p]) => p).filter(([p]) => p))("/dashboard/office/%s", async (page) => {
    serve(staff, ["search.stats"]);
    show(`/dashboard/office/${page}`);
    expect(await screen.findByRole("heading", { level: 1, name: NO })).toBeInTheDocument();
    expect(urls.filter((u) => u.startsWith("/api/admin/"))).toEqual([]);
  });
  it("every office address of the app is in the list, so a new page can't be forgotten", () => {
    const all = [...source.matchAll(/path="\/dashboard\/office\/([\w-]+)/g)].map((m) => m[1]).filter((p) => p !== "start");
    expect(all.length).toBeGreaterThan(18);
    for (const p of all) expect(mayOpen(`/dashboard/office/${p}`, () => true), p).toBe(true);
    expect(mayOpen("/dashboard/office/something-new", () => true)).toBe(false);
  });
  it.each([["a customer", customer], ["a technician", tech]])("%s at the office", async (_n, me) => {
    serve(me);
    const r = show("/dashboard/office/requests");
    await screen.findByRole("heading", { name: NO });
    fireEvent.click(screen.getByRole("link", { name: "رفتن به داشبورد خودم" }));
    await waitFor(() => expect(r.state.location.pathname).toBe(me === tech ? "/dashboard/tech" : "/dashboard/my"));
  });
  it("staff at the technicians' queue", async () => {
    serve(staff, ["requests.work"]);
    show("/dashboard/tech");
    expect(await screen.findByRole("heading", { name: NO })).toBeInTheDocument();
  });
  it("whoever takes requests opens one request, not the list", async () => {
    serve(staff, ["requests.work"], { "/api/requests/r1": { ...REQUEST, assignee: { id: "u1", name: "علی" }, status: "in_progress" } });
    show("/dashboard/office/requests/r1");
    expect(await screen.findByText("PC-7K2M9Q")).toBeInTheDocument();
  });
  it("still loading: neither the page nor the refusal", async () => {
    serve(staff, "wait");
    show("/dashboard/office/requests");
    await side();
    expect(screen.queryByText(NO)).toBeNull();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
  it("the answer failed: a retry, not a page full of buttons", async () => {
    serve(staff, "fail");
    show("/dashboard/office/admins");
    expect(await screen.findByRole("button", { name: "تلاش دوباره" })).toBeInTheDocument();
    expect(screen.queryByText(NO)).toBeNull();
    expect(urls).not.toContain("/api/admin/admins");
  });
  it("without a confirmed number staff land on their details, without a loop", async () => {
    serve({ ...staff, numberNeeded: true });
    const r = show("/dashboard/office/requests");
    await screen.findByRole("heading", { level: 1, name: "اطلاعات من" });
    expect(r.state.location.pathname).toBe("/dashboard/my/info");
  });
});

describe("every role of the server × every office page", () => {
  const pages = OFFICE.flatMap(([, p]) => p);
  it("reads the roles and actions from the server's rules", () => {
    expect(Object.keys(ROLES).sort()).toEqual(["billing", "city_lead", "dispatcher", "finance_manager", "growth", "head_of_ops", "md", "product_tech", "quality_trust", "recruiter_training", "support", "technician_work"]);
    for (const [path, , needs] of pages) for (const a of needs) expect(ACTIONS, path).toContain(a);
  });
  it.each(Object.keys(ROLES))("%s: a link for each page that opens, «دسترسی نداری» for the others", async (role) => {
    const may = (a: string) => ROLES[role].includes(a);
    serve(staff, ROLES[role]);
    const { unmount } = render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/my"]}><App /></MemoryRouter></SessionProvider>);
    const menu = await side();
    await waitFor(() => expect(menu.querySelectorAll("details").length).toBeGreaterThan(1));
    expect(links(menu)).toEqual([...OWN, ...pages.filter(([, , needs]) => needs.some(may)).map(([, text]) => text)]);
    unmount();
    const closed = pages.filter(([p, , needs]) => p && !needs.some(may));
    for (const [page] of closed) {
      serve(staff, ROLES[role]);
      const { unmount } = render(<SessionProvider><MemoryRouter initialEntries={[`/dashboard/office/${page}`]}><App /></MemoryRouter></SessionProvider>);
      await screen.findByRole("heading", { name: NO });
      expect(urls.filter((u) => u.startsWith(`/api/admin/${page}`)), page).toEqual([]);
      unmount();
    }
  }, 20_000);
});

describe("inside a page only the person's own buttons", () => {
  const visit = { id: "o1", code: "PC-8F3K2L", type: "onsite", status: "new", category: "نصب", description: "x", assignee: null, visitChoice: "visit", address: "تهران", customerName: "سارا", createdAt: "2026-12-30T08:00:00Z", isSample: false };
  const leave = { id: "l1", technician: { id: "t1", name: "علی" }, status: "pending", startsAt: "2099-01-01T08:00:00Z", hours: 4, reason: null, decisionReason: null, overlaps: [], endedAt: null, endRequestedAt: null, endDecision: null, createdAt: "2026-12-30T08:00:00Z" };
  const change = { id: "c1", subject: "name", status: "open", note: "غلط است", newName: "علی رضا", currentName: "علی", hasFile: false, currentDocuments: [], user: { name: "علی", email: "a@example.test" }, createdAt: "2026-12-30T08:00:00Z", reason: null };
  it("a request: seeing it gives no closing and no assigning", async () => {
    serve(staff, ["requests.view_all"], { "/api/requests/r1": REQUEST });
    show("/dashboard/office/requests/r1");
    await screen.findByText("PC-7K2M9Q");
    expect(screen.queryByRole("button", { name: "لغو" })).toBeNull();
    expect(screen.queryByRole("button", { name: "سپردن" })).toBeNull();
    expect(urls).not.toContain("/api/admin/technicians");
  });
  it("a request: a dispatcher assigns and doesn't cancel", async () => {
    serve(staff, ["requests.view_all", "requests.assign"], { "/api/requests/r1": REQUEST });
    show("/dashboard/office/requests/r1");
    expect(await screen.findByRole("button", { name: "سپردن" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "لغو" })).toBeNull();
  });
  it.each([
    ["leave", "leave.view", "leave.decide", "/dashboard/office/leave", { "/api/admin/leave": [leave] }, "تأیید", "علی"],
    ["a correction", "change_requests.view", "change_requests.decide", "/dashboard/office/change-requests/c1", { "/api/admin/change-requests/c1": change }, "تأیید", "غلط است"],
    ["a home visit", "onsite.view", "onsite.assign", "/dashboard/office/onsite", { "/api/admin/onsite": [visit] }, "سپردن به کارشناس", "PC-8F3K2L"],
  ])("%s", async (_n, view, decide, path, data, button, seen) => {
    serve(staff, [view], data);
    const { unmount } = render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
    await screen.findByText(seen);
    expect(screen.queryByRole("button", { name: button })).toBeNull();
    unmount();
    serve(staff, [view, decide], data);
    show(path);
    expect(await screen.findByRole("button", { name: button })).toBeInTheDocument();
  });
});

describe("the frame", () => {
  it("staff: the group of the open page is open, a closed one with waiting work says so", async () => {
    serve(staff, ["requests.view_all", "payments.view"], { "/api/admin/requests": [{ id: "r1", status: "new" }] });
    show("/dashboard/office/payments");
    const menu = await side();
    await waitFor(() => expect(menu.querySelector("details[open] > summary")).toHaveTextContent("مالی"));
    const work = within(menu).getByText("کار", { selector: "summary" });
    await waitFor(() => expect(work).toHaveTextContent("کار تازه دارد"));
    expect(menu.querySelectorAll("details[open]")).toHaveLength(1);
    fireEvent.click(work);
    expect(work.closest("details")!.open).toBe(true);
  });
  it("a worker has «درخواست جدید» on their own pages, not on the work pages", async () => {
    serve(tech);
    const r = show("/dashboard/my");
    await side();
    expect(document.querySelector(".hdr-cta")).toHaveAttribute("href", "/dashboard/my/new");
    await act(async () => { await r.navigate("/dashboard/tech"); });
    expect(document.querySelector(".hdr-cta")).toBeNull();
  });
  it("«اطلاعات من» is the worker's own page for a worker", async () => {
    serve(tech, [], { "/api/technician/account": { profile: { skills: [], tools: [], onSite: false, serviceArea: null, preferredHours: null } } });
    show("/dashboard/my/info");
    expect(await screen.findByText("برای اصلاح نام درخواست اصلاح بفرست.")).toBeInTheDocument();
  });
  it("one name: «داشبورد»", async () => {
    serve(customer);
    show("/dashboard/my");
    await side();
    expect(document.querySelector(".who")).toHaveTextContent("داشبورد · علی رضایی");
    expect(document.body.textContent).not.toMatch(/پرتال|پنل مشتری/);
  });
  it.each([["customer", customer, "/dashboard/my"], ["staff", staff, "/dashboard/office/payments"], ["no access", customer, "/dashboard/office"]])("axe finds nothing (%s)", async (_n, me, path) => {
    serve(me, ["requests.view_all", "payments.view"]);
    show(path);
    await screen.findByRole("heading", { level: 1 });
    const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});

describe("old and short addresses", () => {
  it.each([["/customer/credits?need=20", customer, "/dashboard/my/credits", "?need=20"], ["/admin/requests?status=new", staff, "/dashboard/office/requests", "?status=new"], ["/technician", tech, "/dashboard/tech", ""],
    ["/dashboard", customer, "/dashboard/my", ""], ["/dashboard", tech, "/dashboard/tech", ""], ["/dashboard", staff, "/dashboard/office/requests", ""], ["/", customer, "/dashboard/my", ""]])("%s", async (from, me, to, search) => {
    serve(me, ["requests.view_all"]);
    const r = show(from);
    await waitFor(() => expect([r.state.location.pathname, r.state.location.search]).toEqual([to, search]));
  });
  it("signed out: the login page keeps the page to return to", async () => {
    serve(null);
    const r = show("/customer/credits?need=20");
    await waitFor(() => expect(r.state.location.pathname).toBe("/login"));
    expect(new URLSearchParams(r.state.location.search).get("next")).toBe("/dashboard/my/credits?need=20");
  });
});
