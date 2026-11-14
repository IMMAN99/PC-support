import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { AdminHome } from "../pages/AdminHome";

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
