// Part S task 8: search on the admin requests, applications and activity-log pages (spec §8a, §9, §10, §12).
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { AdminRequests } from "../pages/AdminRequests";
import { AdminApplications } from "../pages/AdminApplications";
import { AdminAudit } from "../pages/AdminAudit";
import { ONSITE_TOPICS, REMOTE_TOPICS, UNKNOWN_SERVICE } from "../fa";
import { RequestDetail } from "../components/RequestDetail";
import { SessionProvider } from "../session";

type Body = Record<string, unknown>;
let calls: { url: string; body: Body }[] = [];
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function mockFetch(handler: (url: string, body: Body) => Response | Promise<Response>) {
  calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Body) : {};
    calls.push({ url: String(url), body });
    return handler(String(url), body);
  }) as unknown as typeof fetch;
}
const posts = (url: string) => calls.filter((c) => c.url === url).map((c) => c.body);
function Loc() { const l = useLocation(); return <output data-testid="loc">{l.pathname + l.search}</output>; }
const at = (ui: React.ReactNode, path = "/") => render(<MemoryRouter initialEntries={[path]}>{ui}<Loc /></MemoryRouter>);
const typeInto = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const REQ = "/api/admin/requests/search";
const req = (o: Body = {}) => ({ id: "r1", code: "PC-ABC123", type: "remote", status: "new", category: "شبکه", customerName: "سارا کریمی",
  createdAt: "2026-10-20T08:00:00Z", isSample: false, unclaimedAlert: false, assignee: { name: "علی رضایی" }, ...o });

beforeEach(() => sessionStorage.clear());

describe("S-1 admin requests", () => {
  it("lists with filters only (no q), replaces the username box, and keeps the search text out of the URL", async () => {
    mockFetch(() => json({ items: [req()], nextCursor: null, total: 1, mode: "all" }));
    at(<AdminRequests />, "/dashboard/office/requests");
    await screen.findByText("PC-ABC123");
    expect(posts(REQ)).toEqual([{ limit: 20 }]);
    expect(screen.queryByLabelText("نام کاربری مشتری")).toBeNull();
    expect(calls.filter((c) => !c.url.endsWith("/search") && c.url.startsWith("/api/admin/requests")).every((c) => c.url === "/api/admin/requests?status=new")).toBe(true); // only the alert banner's list

    // on a phone the filters wait behind this button (styles.css); it says how many are on, so a filtered list is never a surprise
    const fold = screen.getByRole("button", { name: "فیلترها" });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(fold);
    expect(fold).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(fold.getAttribute("aria-controls")!)).toContainElement(screen.getByLabelText("وضعیت"));

    fireEvent.change(screen.getByLabelText("وضعیت"), { target: { value: "new" } });
    fireEvent.change(screen.getByLabelText("نوع"), { target: { value: "remote" } });
    await waitFor(() => expect(posts(REQ).at(-1)).toEqual({ status: "new", type: "remote", limit: 20 }));
    expect(screen.getByTestId("loc")).toHaveTextContent("/dashboard/office/requests?status=new&type=remote");
    expect(fold).toHaveTextContent("فیلترها (۲)");

    typeInto("جستجو", "09121234567");
    await waitFor(() => expect(posts(REQ).at(-1)).toEqual({ status: "new", type: "remote", q: "09121234567", limit: 20 }));
    expect(screen.getByTestId("loc")).toHaveTextContent(/^\/dashboard\/office\/requests\?status=new&type=remote$/);
    expect(sessionStorage.getItem("pp-search:requests")).toBe("09121234567");
  });

  it("the «نوع مشکل» filter lists all topics, sets ?topic= and is sent with the search", async () => {
    mockFetch(() => json({ items: [req()], nextCursor: null, total: 1, mode: "all" }));
    at(<AdminRequests />, "/dashboard/office/requests");
    await screen.findByText("PC-ABC123");
    const sel = screen.getByLabelText("نوع مشکل");
    expect(within(sel).getAllByRole("option").map((o) => o.textContent)).toEqual(["همه", UNKNOWN_SERVICE, ...REMOTE_TOPICS, ...ONSITE_TOPICS]);
    fireEvent.change(sel, { target: { value: ONSITE_TOPICS[0] } });
    await waitFor(() => expect(posts(REQ).at(-1)).toEqual({ topic: ONSITE_TOPICS[0], limit: 20 }));
    expect(screen.getByTestId("loc").textContent).toBe(`/dashboard/office/requests?${new URLSearchParams({ topic: ONSITE_TOPICS[0] })}`);
  });

  it("a shared filter link in a fresh session applies the filters and leaves the box empty", async () => {
    mockFetch(() => json({ items: [req()], nextCursor: null, total: 1, mode: "all" }));
    at(<AdminRequests />, "/dashboard/office/requests?status=new&type=remote");
    await screen.findByText("PC-ABC123");
    expect(posts(REQ)).toEqual([{ status: "new", type: "remote", limit: 20 }]);
    expect(screen.getByLabelText("جستجو")).toHaveValue("");
    expect(screen.getByLabelText("وضعیت")).toHaveValue("new");
  });

  it("highlights the visible columns in exact mode only", async () => {
    let mode = "exact";
    mockFetch(() => json({ items: [req()], nextCursor: null, total: 1, mode }));
    const { container } = at(<AdminRequests />);
    await screen.findByText("PC-ABC123");
    typeInto("جستجو", "سارا");
    await waitFor(() => expect(container.querySelector("mark")).not.toBeNull());
    expect(container.querySelector("mark")).toHaveTextContent("سارا");
    mode = "typo";
    typeInto("جستجو", "سارر");
    await waitFor(() => expect(screen.getByText("نتیجه‌ای دقیقاً پیدا نشد؛ این‌ها نزدیک‌اند:")).toBeInTheDocument());
    expect(container.querySelector("mark")).toBeNull();
  });

  it("marks only searched columns: code and customer, never the topic or the technician", async () => {
    mockFetch(() => json({ items: [req()], nextCursor: null, total: 1, mode: "exact" }));
    const { container } = at(<AdminRequests />);
    await screen.findByText("PC-ABC123");
    typeInto("جستجو", "شبکه علی");
    await waitFor(() => expect(posts(REQ).at(-1)).toEqual({ q: "شبکه علی", limit: 20 }));
    await screen.findByText("۱ نتیجه");
    expect(container.querySelector("mark")).toBeNull();
    typeInto("جستجو", "کریمی");
    await waitFor(() => expect(container.querySelector("mark")).toHaveTextContent("کریمی"));
  });

  it("«بیشتر» loads the next page with its cursor and appends", async () => {
    mockFetch((_u, b) => b.cursor
      ? json({ items: [req({ id: "r2", code: "PC-NEXT22" })], nextCursor: null, total: null, mode: "all" })
      : json({ items: [req()], nextCursor: "c1", total: 2, mode: "all" }));
    at(<AdminRequests />);
    fireEvent.click(await screen.findByRole("button", { name: "بیشتر" }));
    await screen.findByText("PC-NEXT22");
    expect(screen.getByText("PC-ABC123")).toBeInTheDocument();
    expect(posts(REQ).at(-1)).toEqual({ cursor: "c1", limit: 20 });
    expect(screen.queryByRole("button", { name: "بیشتر" })).toBeNull();
  });

  it("while a new search loads, the old rows stay, dimmed, with aria-busy", async () => {
    let release!: (r: Response) => void;
    mockFetch((_u, b) => b.q ? new Promise<Response>((r) => { release = r; }) : json({ items: [req()], nextCursor: null, total: 1, mode: "all" }));
    const { container } = at(<AdminRequests />);
    await screen.findByText("PC-ABC123");
    expect(container.querySelector("[aria-busy='true']")).toBeNull();
    typeInto("جستجو", "سارا");
    await waitFor(() => expect(container.querySelector("[aria-busy='true']")).not.toBeNull());
    const busy = container.querySelector("[aria-busy='true']")!;
    expect(busy).toHaveClass("dim");
    expect(within(busy as HTMLElement).getByText("PC-ABC123")).toBeInTheDocument();
    release(json({ items: [], nextCursor: null, total: 0, mode: "exact" }));
    await screen.findAllByText("چیزی پیدا نشد");
    expect(container.querySelector("[aria-busy='true']")).toBeNull();
  });

  describe("unclaimed-alert banner", () => {
    const BANNER = /^[2۲] درخواست بیش از ۱۵ دقیقه در صف مانده است\.$/;
    const banner = () => screen.queryByText(/بیش از ۱۵ دقیقه در صف مانده است/);
    const ALERTS = "/api/admin/requests?status=new";
    const stuck = [req({ id: "s1", unclaimedAlert: true }), req({ id: "s2", unclaimedAlert: true }), req({ id: "s3", unclaimedAlert: false })];

    it("counts from GET /api/admin/requests?status=new, not from the search page, and ignores the search text and filters", async () => {
      // The search page holds no alerting row (they are on page 2 / excluded by q), yet the banner shows both.
      mockFetch((u) => u === ALERTS ? json(stuck) : json({ items: [req()], nextCursor: "c1", total: 60, mode: "all" }));
      at(<AdminRequests />);
      expect(await screen.findByText(BANNER)).toBeInTheDocument();
      typeInto("جستجو", "کریمی");
      fireEvent.change(screen.getByLabelText("نوع"), { target: { value: "onsite" } });
      await waitFor(() => expect(posts(REQ).at(-1)).toEqual({ type: "onsite", q: "کریمی", limit: 20 }));
      await screen.findByText("PC-ABC123");
      expect(screen.getByText(BANNER)).toBeInTheDocument();
    });

    it("the GET address carries no query text and no filters", async () => {
      mockFetch((u) => u === ALERTS ? json(stuck) : json({ items: [], nextCursor: null, total: 0, mode: "exact" }));
      at(<AdminRequests />, "/dashboard/office/requests?status=resolved&type=remote");
      await waitFor(() => expect(banner()).not.toBeNull());
      typeInto("جستجو", "09121234567");
      await waitFor(() => expect(posts(REQ).at(-1)).toMatchObject({ q: "09121234567" }));
      const gets = calls.filter((c) => c.url.startsWith("/api/admin/requests") && !c.url.endsWith("/search")).map((c) => c.url);
      expect(gets.length).toBeGreaterThan(0);
      expect(new Set(gets)).toEqual(new Set([ALERTS]));
    });

    it("no banner when nothing is stuck", async () => {
      mockFetch((u) => u === ALERTS ? json([stuck[2]]) : json({ items: [req()], nextCursor: null, total: 1, mode: "all" }));
      at(<AdminRequests />);
      await screen.findByText("PC-ABC123");
      await waitFor(() => expect(calls.some((c) => c.url === ALERTS)).toBe(true));
      expect(banner()).toBeNull();
    });
  });

  it("a 401 refreshes the session (so the guard can redirect), and shows the error with «دوباره»", async () => {
    mockFetch((u) => u === "/api/me" ? json({ message: "UNAUTHORIZED" }, 401) : json({ message: "UNAUTHORIZED" }, 401));
    at(<SessionProvider><AdminRequests /></SessionProvider>);
    await screen.findByText("جستجو انجام نشد؛ دوباره امتحان کن.");
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/me")).toHaveLength(2)); // once on mount, once after the 401
  });
});

describe("S-2 admin applications", () => {
  const APP = "/api/admin/applications/search";
  const app = { id: "a1", status: "submitted", submittedAt: "2026-10-20T08:00:00Z", createdAt: "2026-10-20T08:00:00Z",
    user: { name: "کارشناس نمونه", email: "tech@example.test", isSenior: false } };

  it("keeps the default status filter in the URL only and highlights name and email", async () => {
    mockFetch(() => json({ items: [app], nextCursor: null, total: 1, mode: "exact" }));
    const { container } = at(<AdminApplications />, "/dashboard/office/applications");
    await screen.findByText("بررسی");
    expect(posts(APP)).toEqual([{ status: "needs_action", limit: 50 }]);
    typeInto("جستجو", "tech");
    await waitFor(() => expect(posts(APP).at(-1)).toEqual({ status: "needs_action", q: "tech", limit: 50 }));
    await waitFor(() => expect(container.querySelector("mark")).toHaveTextContent("tech"));
    expect(screen.getByTestId("loc")).toHaveTextContent(/^\/dashboard\/office\/applications$/);

    fireEvent.change(screen.getByLabelText("وضعیت"), { target: { value: "" } }); // «همه»
    await waitFor(() => expect(posts(APP).at(-1)).toEqual({ q: "tech", limit: 50 }));
    expect(screen.getByTestId("loc").textContent).not.toContain("tech");
  });
});

describe("S-3 activity log", () => {
  const AUD = "/api/admin/audit/search";
  const PEOPLE = "/api/admin/people/search";
  const row = (o: Body = {}) => ({ id: "l1", action: "leave.approved", actorId: "u1abcdefghijklmnop", target: "t1abcdefghijklmnop", details: null, ip: null,
    createdAt: "2026-10-20T08:00:00Z", actorName: "مدیر نمونه", actorRole: "admin", ...o });
  const handler = (rows: unknown[]) => (u: string) => u === PEOPLE
    ? json([{ id: "u1abcdefghijklmnop", name: "سارا کریمی", role: "technician", username: "sara_k" }])
    : json({ items: rows, nextCursor: null, total: rows.length, mode: "all" });

  it("picks a person by name: filters by id, id stays out of the URL", async () => {
    mockFetch(handler([row()]));
    at(<AdminAudit />, "/dashboard/office/audit");
    await screen.findByRole("table");
    expect(posts(AUD)).toEqual([{ limit: 20 }]);
    typeInto("شخص", "سارا");
    fireEvent.click(await screen.findByRole("button", { name: /سارا کریمی/ }));
    expect(posts(PEOPLE)).toEqual([{ q: "سارا" }]);
    await waitFor(() => expect(posts(AUD).at(-1)).toEqual({ person: "u1abcdefghijklmnop", limit: 20 }));
    expect(screen.getByTestId("loc")).toHaveTextContent(/^\/dashboard\/office\/audit$/);
    expect(sessionStorage.getItem("pp-search:audit-person")).toBe("u1abcdefghijklmnop");
    fireEvent.click(screen.getByRole("button", { name: "پاک کردن" }));
    await waitFor(() => expect(posts(AUD).at(-1)).toEqual({ limit: 20 }));
    expect(sessionStorage.getItem("pp-search:audit-person")).toBeNull();
  });

  it("a pasted full id that matches nobody by name filters directly", async () => {
    mockFetch((u, b) => u === PEOPLE ? json([]) : handler([row()])(u));
    at(<AdminAudit />);
    await screen.findByRole("table");
    const id = "3mnMglOnHbMnLpTRCAdqwP11jiWFl5rn"; // Better Auth ids: 32 letters and digits
    typeInto("شخص", id);
    await waitFor(() => expect(posts(AUD).at(-1)).toEqual({ person: id, limit: 20 }));
  });

  it("unmatched text that merely looks like an id (a username) sets no filter; «فیلتر با شناسه» does it on request", async () => {
    mockFetch((u, b) => u === PEOPLE ? json([]) : handler([row()])(u));
    at(<AdminAudit />);
    await screen.findByRole("table");
    typeInto("شخص", "karimi99");
    expect(await screen.findByText("چیزی پیدا نشد")).toBeInTheDocument();
    expect(screen.getByLabelText("شخص")).toHaveValue("karimi99");
    expect(posts(AUD).every((b) => !("person" in b))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "فیلتر با شناسه" }));
    await waitFor(() => expect(posts(AUD).at(-1)).toEqual({ person: "karimi99", limit: 20 }));
  });

  it("action, from and to are URL filters and go into the body", async () => {
    mockFetch(handler([row()]));
    at(<AdminAudit />);
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("رویداد"), { target: { value: "leave." } });
    fireEvent.change(screen.getByLabelText("از تاریخ"), { target: { value: "1405/07/09" } });
    fireEvent.change(screen.getByLabelText("تا تاریخ"), { target: { value: "1405/07/28" } });
    await waitFor(() => expect(posts(AUD).at(-1)).toEqual({ action: "leave.", from: "2026-10-01", to: "2026-10-20", limit: 20 }));
    expect(screen.getByTestId("loc")).toHaveTextContent("/?action=leave.&from=2026-10-01&to=2026-10-20");
  });

  it("a shared link applies the filters; the person is not in it", async () => {
    mockFetch(handler([row()]));
    at(<AdminAudit />, "/dashboard/office/audit?action=leave.&from=2026-10-01");
    const fold = await screen.findByRole("button", { name: "فیلترها (۲)" });   // behind a button on phones, as on the request list
    expect(fold).toHaveAttribute("aria-expanded", "false");
    await screen.findByRole("table");
    expect(posts(AUD)).toEqual([{ action: "leave.", from: "2026-10-01", limit: 20 }]);
    expect(screen.getByLabelText("شخص")).toHaveValue("");
  });

  it("shows the name of a live actor, «حساب حذف‌شده» + 8 characters for a missing one, «سیستم» for none", async () => {
    mockFetch(handler([row(), row({ id: "l2", actorId: "gone1234567890", actorName: null, actorRole: null }), row({ id: "l3", actorId: null, actorName: null, actorRole: null })]));
    at(<AdminAudit />);
    await screen.findByRole("table");
    expect(screen.getByText("حساب حذف‌شده")).toBeInTheDocument();
    expect(screen.getByText("gone1234")).toBeInTheDocument();
    expect(screen.getByText("سیستم")).toBeInTheDocument();
  });

  it("«بیشتر» appends the next page", async () => {
    mockFetch((u, b) => u === AUD && b.cursor
      ? json({ items: [row({ id: "l9", action: "auth.sign_in" })], nextCursor: null, total: null, mode: "all" })
      : json({ items: [row()], nextCursor: "c1", total: 2, mode: "all" }));
    at(<AdminAudit />);
    fireEvent.click(await screen.findByRole("button", { name: "بیشتر" }));
    const table = within(screen.getByRole("table"));
    await waitFor(() => expect(table.getByText("ورود")).toBeInTheDocument());
    expect(table.getByText("مرخصی تأیید شد")).toBeInTheDocument();
  });
});

describe("§8a a listed request deleted meanwhile", () => {
  it("opening it shows «این مورد دیگر وجود ندارد»", async () => {
    mockFetch(() => json({ message: "Not Found", statusCode: 404 }, 404));
    render(<MemoryRouter initialEntries={["/dashboard/office/requests/gone"]}><Routes>
      <Route path="/dashboard/office/requests/:id" element={<RequestDetail role="admin" />} /></Routes></MemoryRouter>);
    expect(await screen.findByText("این مورد دیگر وجود ندارد")).toBeInTheDocument();
  });
});
