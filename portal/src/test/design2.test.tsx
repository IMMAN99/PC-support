import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { AdminHome } from "../pages/AdminHome";
import { AdminRequests } from "../pages/AdminRequests";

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
    expect(tile("درخواست همکاری برای بررسی")).toHaveAttribute("href", "/admin/applications");
    expect(tile("درخواست مشتری بدون کارشناس")).toHaveTextContent("۳");
    expect(tile("درخواست مشتری بدون کارشناس")).toHaveAttribute("href", "/admin/requests?status=new");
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
    expect(within(banner).getByRole("link", { name: "دیدن صف" })).toHaveAttribute("href", "/admin/requests?status=new");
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
