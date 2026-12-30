import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { AdminReview } from "../pages/AdminReview";
import { AdminHome } from "../pages/AdminHome";
import { AdminRequests } from "../pages/AdminRequests";
import { AdminApplications } from "../pages/AdminApplications";
import { AdminAudit } from "../pages/AdminAudit";
import { AdminChangeRequest } from "../pages/AdminChangeRequests";

function serve(map: Record<string, unknown>) {
  globalThis.fetch = vi.fn(async (url: string) => {
    for (const [k, v] of Object.entries(map)) if (String(url).includes(k)) return new Response(JSON.stringify(v), { status: 200 });
    return new Response("[]", { status: 200 });
  }) as unknown as typeof fetch;
}

describe("admin overview (DES-01)", () => {
  it("shows what waits in each queue, links to it, and counts only open change requests and waiting leave", async () => {
    serve({
      "applications?status=needs_action": [{}, {}],
      "requests?status=new": [{}, {}, {}],
      "change-requests": [{ status: "open" }, { status: "approved" }],
      "/api/admin/leave": [{ status: "pending" }, { status: "approved" }, { status: "approved", endRequestedAt: "2026-11-01T00:00:00Z", endDecision: null, endedAt: null }],
    });
    render(<MemoryRouter><AdminHome /></MemoryRouter>);
    const tile = (label: string) => screen.getByText(label).closest("a")!;
    await waitFor(() => expect(tile("درخواست همکاری برای بررسی")).toHaveTextContent("۲"));
    expect(tile("درخواست همکاری برای بررسی")).toHaveAttribute("href", "/dashboard/office/applications");
    expect(tile("درخواست مشتری بدون کارشناس")).toHaveTextContent("۳");
    expect(tile("درخواست مشتری بدون کارشناس")).toHaveAttribute("href", "/dashboard/office/requests?status=new");
    expect(tile("درخواست اصلاح باز")).toHaveTextContent("۱");
    expect(tile("مرخصی در انتظار تصمیم")).toHaveTextContent("۲");
  });
});

describe("admin requests list (DES-07, DES-08, DES-09)", () => {
  const search = (items: unknown[]) => (globalThis.fetch = vi.fn(async (url: string) => {
    if (String(url).endsWith("/search")) return new Response(JSON.stringify({ items, nextCursor: null, total: items.length, mode: "exact" }), { status: 200 });
    return new Response(JSON.stringify([{ unclaimedAlert: true }, { unclaimedAlert: true }]), { status: 200 });
  }) as unknown as typeof fetch);

  it("the unclaimed banner links to the new-request queue", async () => {
    search([]);
    render(<MemoryRouter><AdminRequests /></MemoryRouter>);
    const banner = await screen.findByRole("status");
    expect(within(banner).getByRole("link", { name: "دیدن صف" })).toHaveAttribute("href", "/dashboard/office/requests?status=new");
  });

  it("no match shows a real empty state whose button clears the search", async () => {
    search([]);
    render(<MemoryRouter><AdminRequests /></MemoryRouter>);
    const box = screen.getByLabelText("جستجو");
    fireEvent.change(box, { target: { value: "صفحهٔ آبی" } });
    expect(await screen.findByText("چیزی پیدا نشد")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "پاک کردن جستجو" }));
    expect(box).toHaveValue("");
  });

  it("asks for 20 rows per page", async () => {
    search([]);
    render(<MemoryRouter><AdminRequests /></MemoryRouter>);
    await waitFor(() => expect(JSON.parse(String((vi.mocked(globalThis.fetch).mock.calls.find((c) => String(c[0]).endsWith("/search"))![1] as RequestInit).body)).limit).toBe(20));
  });
});

describe("applications list", () => {
  it("lets a long email wrap, so one row fits a phone", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ items: [{ id: "a1", status: "submitted", submittedAt: null, createdAt: "2026-10-20T08:00:00Z",
      user: { name: "نادر فنی", email: "technician.long.name@example.test", isSenior: false } }], nextCursor: null, total: 1, mode: "all" }), { status: 200 })) as unknown as typeof fetch;
    render(<MemoryRouter><AdminApplications /></MemoryRouter>);
    expect((await screen.findByText("technician.long.name@example.test")).closest("td")).not.toHaveClass("nw");
  });
});

describe("activity log rows (DES-03)", () => {
  const row = (o: object) => ({ id: "x" + Math.random(), action: "request.viewed", actorId: "u1", actorName: "علی", actorRole: "admin", target: "11111111-2222-3333-4444-555555555555", details: {}, ip: "127.0.0.1", createdAt: "2026-10-20T08:00:00Z", ...o });
  it("shows Persian action names, links request targets, hides empty details and puts the rest behind a disclosure", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ items: [
      row({}), row({ action: "admin.created", target: "abcdefgh1234", details: { via: "cli", email: "a@b.test" } }), row({ action: "future.thing", details: null }),
    ], nextCursor: null, total: 3, mode: "all" }), { status: 200 })) as unknown as typeof fetch;
    const { container } = render(<MemoryRouter><AdminAudit /></MemoryRouter>);
    await waitFor(() => expect(container.querySelector("table")).not.toBeNull());
    expect(within(container.querySelector("table")!).getAllByText("درخواست مشتری دیده شد")).toHaveLength(1);
    expect(within(container.querySelector("table")!).getByText("مدیر ساخته شد")).toBeInTheDocument();
    expect(screen.getByText("future.thing")).toBeInTheDocument(); // unknown keys stay readable
    expect(screen.queryByText("request.viewed")).toBeNull();
    expect(screen.getAllByRole("link", { name: "باز کردن" })[0]).toHaveAttribute("href", "/dashboard/office/requests/11111111-2222-3333-4444-555555555555");
    expect(screen.queryByText("{}")).toBeNull();
    expect(container.querySelectorAll("details")).toHaveLength(1);
    expect(screen.getByText("جزئیات", { selector: "summary" })).toBeInTheDocument();
    expect(container.querySelector("td[data-label='IP']")).toHaveClass("nw");
  });
});

describe("application review decision (DES-04)", () => {
  const detail = { application: { id: "a1", userId: "u1", status: "under_review", submittedAt: null, decidedAt: null, decisionReason: null, requestedItems: [], requestMessage: null,
    interviewAt: null, interviewOutcome: null, interviewNotes: null, notes: [] },
    user: { id: "u1", name: "کارشناس", email: "t@example.test", emailVerified: true, phoneNumber: null, phoneNumberVerified: false, isSenior: false },
    profile: null, documents: [], declarations: [], missing: [], requestableItems: ["id_card"] };
  let posts: string[] = [];
  beforeEach(() => {
    posts = [];
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(String(url)); return new Response("{}", { status: 200 }); }
      return new Response(JSON.stringify(detail), { status: 200 });
    }) as unknown as typeof fetch;
  });
  const show = () => render(<MemoryRouter initialEntries={["/dashboard/office/applications/a1"]}><Routes><Route path="/dashboard/office/applications/:id" element={<AdminReview />} /></Routes></MemoryRouter>);

  it("has three separate actions; reject needs a reason and a confirmation", async () => {
    show();
    await screen.findByRole("heading", { name: "رد درخواست" });
    expect(screen.getByRole("heading", { name: "تأیید" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "درخواست اطلاعات بیشتر" })).toBeInTheDocument();
    const reject = screen.getByRole("button", { name: "رد" });
    expect(reject).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/دلیل رد/), { target: { value: "مدارک ناقص است" } });
    expect(reject).toBeEnabled();
    fireEvent.click(reject);
    const dlg = await screen.findByRole("alertdialog");
    expect(posts).toEqual([]);
    fireEvent.click(within(dlg).getByRole("button", { name: "رد درخواست" }));
    await waitFor(() => expect(posts).toEqual(["/api/admin/applications/a1/reject"]));
  });

  it("asking for more info is confirmed too and needs at least one item", async () => {
    show();
    const send = await screen.findByRole("button", { name: "فرستادن درخواست" });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(send);
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "فرستادن" }));
    await waitFor(() => expect(posts).toEqual(["/api/admin/applications/a1/request-info"]));
  });

  it("the interview result starts empty and cannot be saved without a choice", async () => {
    show();
    const result = await screen.findByLabelText("نتیجه");
    expect(result).toHaveValue("");
    expect(screen.getByRole("button", { name: "ثبت مصاحبه" })).toBeDisabled();
    fireEvent.change(result, { target: { value: "passed" } });
    expect(screen.getByRole("button", { name: "ثبت مصاحبه" })).toBeEnabled();
  });
});

describe("change request before/after (DES-10)", () => {
  it("shows the current and the requested name side by side with only the changed part marked", async () => {
    const d = { id: "c1", subject: "name", note: "غلط املایی", newName: "علی رضایی", hasFile: false, status: "open", reason: null, createdAt: "2026-10-20T08:00:00Z", decidedAt: null,
      user: { id: "u1", name: "علی رضائی", email: "a@example.test" }, currentName: "علی رضائی", currentDocuments: [] };
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(d), { status: 200 })) as unknown as typeof fetch;
    const { container } = render(<MemoryRouter initialEntries={["/dashboard/office/change-requests/c1"]}><Routes><Route path="/dashboard/office/change-requests/:id" element={<AdminChangeRequest />} /></Routes></MemoryRouter>);
    await screen.findByText("نام فعلی");
    expect(screen.getByText("نام درخواستی")).toBeInTheDocument();
    const [before, after] = [...container.querySelectorAll(".diff-col")];
    expect(before.querySelector("mark")).toHaveTextContent("ئ");
    expect(after.querySelector("mark")).toHaveTextContent("ی");
    expect(before.textContent).toContain("علی رض");
  });
});
