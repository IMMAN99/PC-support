import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router";
import source from "../App.tsx?raw";
import { App } from "../App";
import { mayOpen, OFFICE } from "../menu";
import { SessionProvider } from "../session";
import { ACTIONS, GRANTS } from "./perms";

const BASE = { id: "u1", email: "u@example.test", name: "علی رضایی", isSenior: false, twoFactorEnabled: true, username: null, displayUsername: null, phoneNumber: "09120000000", applicationStatus: null as string | null };
const REQUEST = { id: "r1", code: "PC-7K2M9Q", type: "remote", status: "new", category: "اینترنت", description: "وصل نمی‌شود", createdAt: "2026-12-30T08:00:00Z", assignee: null, hasPhone: false, events: [], publicNote: null, urgent: false, isSample: false };
let urls: string[] = [];
function serve(me: object | null, actions: string[] | "fail" | "wait" = [], more: Record<string, unknown> = {}) {
  urls = [];
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url).split("?")[0], json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    urls.push(String(url));
    if (u === "/api/me") return me ? json({ ...BASE, ...me }) : json({}, 401);
    if (u === "/api/me/permissions") return actions === "wait" ? new Promise<Response>(() => {}) : actions === "fail" ? json({}, 500) : json({ admin: false, jobs: [], actions });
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
    ["a former staff member with money left", { ...customer, workWallet: true }, [...OWN, "کیف پول من"]],
    ["an approved technician", tech, [...OWN, "صف درخواست‌ها", "کیف پول من", "پیام‌های دفتر", "مرخصی", "وضعیت همکاری"]],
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
  it("a capital letter in the address changes nothing", async () => {
    serve(staff, ["stats.view"]);
    show("/Dashboard/Office/admins");
    expect(await screen.findByRole("heading", { name: NO })).toBeInTheDocument();
    expect(urls).not.toContain("/api/admin/admins");
  });
  it.each([
    ["suspended", "leave", false], ["suspended", "requests/r1", false], ["suspended", "wallet", true], ["revoked", "wallet", true], ["submitted", "wallet", false], ["submitted", "leave", false], ["approved", "leave", true],
  ])("a technician who is %s at /dashboard/tech/%s: opens %s", async (applicationStatus, page, opens) => {
    serve({ ...tech, applicationStatus });
    show(`/dashboard/tech/${page}`);
    await side();
    if (opens) await waitFor(() => expect(urls.some((u) => u.startsWith("/api/technician/") || u.startsWith("/api/leave"))).toBe(true));
    else expect(await screen.findByRole("heading", { name: NO })).toBeInTheDocument();
    if (opens) expect(screen.queryByText(NO)).toBeNull();
  });
  it.each([[true, "wallet", true], [true, "leave", false], [false, "wallet", false]])("a customer with work money (%s) at /dashboard/tech/%s: opens %s", async (workWallet, page, opens) => {
    serve({ ...customer, workWallet });
    show(`/dashboard/tech/${page}`);
    if (opens) await waitFor(() => expect(urls).toContain("/api/technician/wallet"));
    else expect(await screen.findByRole("heading", { name: NO })).toBeInTheDocument();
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

describe("every job of the server × every office page", () => {
  const pages = OFFICE.flatMap(([, p]) => p);
  it("reads the jobs and actions from the server's files", () => {
    expect(Object.keys(GRANTS)).toHaveLength(1 + 41 + 5);
    for (const [path, , needs] of pages) for (const a of needs) expect(ACTIONS, path).toContain(a);
  });
  it.each(Object.keys(GRANTS))("%s: a link for each page that opens, «دسترسی نداری» for the others", async (role) => {
    const may = (a: string) => GRANTS[role].includes(a);
    serve(staff, GRANTS[role]);
    const { unmount } = render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/my"]}><App /></MemoryRouter></SessionProvider>);
    const menu = await side();
    const opens = pages.some(([, , needs]) => needs.some(may));
    expect(opens, "a job alone leads to its page").toBe(role !== "search.stats");   // nothing shows the search statistics yet
    if (opens) await waitFor(() => expect(menu.querySelectorAll("details").length).toBeGreaterThan(1));
    expect(links(menu)).toEqual([...OWN, ...pages.filter(([, , needs]) => needs.some(may)).map(([, text]) => text)]);
    unmount();
    const closed = pages.filter(([p, , needs]) => p && !needs.some(may));
    for (const [page] of closed) {
      serve(staff, GRANTS[role]);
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
  it("a request that is no longer theirs leads a worker back to their own queue", async () => {
    serve(staff, ["requests.work"]);
    const answer = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string) => (String(url) === "/api/requests/r9" ? new Response(JSON.stringify({ message: "FORBIDDEN" }), { status: 403 }) : answer(url))) as unknown as typeof fetch;
    show("/dashboard/office/requests/r9");
    expect(await screen.findByRole("link", { name: "بازگشت" })).toHaveAttribute("href", "/dashboard/office/work");
  });
  it("the activity report links only to requests the person may open", async () => {
    const found = { "/api/admin/audit/search": { items: [{ id: "e1", action: "request.viewed", target: "r9-aaaaaaaa", actorId: null, actorName: null, details: null, ip: null, createdAt: "2026-12-30T08:00:00Z" }], nextCursor: null, total: 1, mode: "all" } };
    serve(staff, ["audit.read", "requests.work"], found);
    const { unmount } = render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/office/audit"]}><App /></MemoryRouter></SessionProvider>);
    await screen.findByText("r9-aaaaa");
    expect(screen.queryByRole("link", { name: "باز کردن" })).toBeNull();
    unmount();
    serve(staff, ["audit.read", "requests.view_all"], found);
    show("/dashboard/office/audit");
    expect(await screen.findByRole("link", { name: "باز کردن" })).toBeInTheDocument();
  });
  it("only an approver can refuse a withdrawal that is already approved", async () => {
    const row = (id: string, status: string) => ({ id, status, credits: 10, amountToman: 70000, sheba: "IR820540102680020817909002", holderName: "x", createdAt: "2026-12-24T08:00:00Z", preparedBy: "w", approvedBy: "w", customerName: "x", customerPhone: null });
    const rows = { "/api/admin/cashouts": [row("c1", "prepared"), row("c2", "approved")] };
    for (const [actions, n] of [[["cashouts.view", "cashouts.prepare", "cashouts.mark_paid"], 1], [["cashouts.view", "cashouts.approve"], 2]] as const) {
      serve(staff, [...actions], rows);
      const { unmount } = render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/office/cashouts"]}><App /></MemoryRouter></SessionProvider>);
      await waitFor(() => expect(screen.getAllByRole("button", { name: "رد" })).toHaveLength(n));
      unmount();
    }
  });
  it("the overview says «هنوز هیچ بخشی» only to somebody with no page at all", async () => {
    serve(staff, ["audit.read"]);
    const { unmount } = render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/office"]}><App /></MemoryRouter></SessionProvider>);
    await screen.findByRole("heading", { level: 1, name: "نمای کلی" });
    await waitFor(() => expect(urls.length).toBeGreaterThan(2));
    expect(screen.queryByText(/هنوز هیچ بخشی برایت باز نیست/)).toBeNull();
    unmount();
    serve(staff, []);
    show("/dashboard/office");
    expect(await screen.findByText(/هنوز هیچ بخشی برایت باز نیست/)).toBeInTheDocument();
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
  it.each(["/dashboard/my/new", "/dashboard/my/requests/PC-7K2M9Q"])("staff at %s: their own group is open", async (path) => {
    serve(staff, ["payments.view"]);
    show(path);
    expect((await side()).querySelector("details[open] > summary")).toHaveTextContent("حساب من");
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
