import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { AdminRequests } from "../pages/AdminRequests";
import { AdminApplications } from "../pages/AdminApplications";

const ROWS: Record<string, unknown> = {
  "/api/admin/requests/search": [{ id: "r1", code: "PC-ABC123", type: "remote", status: "new", category: "شبکه", customerName: "مشتری",
    createdAt: "2026-10-20T08:00:00Z", isSample: false, unclaimedAlert: true, assignee: null }],
  "/api/admin/applications/search": [{ id: "a1", status: "submitted", submittedAt: "2026-10-20T08:00:00Z", createdAt: "2026-10-20T08:00:00Z",
    user: { name: "کارشناس", email: "tech@example.test", isSenior: false } }],
};

/** Every cell of a phone-card table must carry its column title, so the card can label it. */
async function expectLabelledCells(container: HTMLElement) {
  await vi.waitFor(() => expect(container.querySelector("table")).not.toBeNull());
  const tables = container.querySelectorAll("table");
  for (const table of tables) {
    expect(table).toHaveClass("cards-on-phone");
    const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent ?? "");
    for (const tr of table.querySelectorAll("tbody tr")) {
      [...tr.querySelectorAll("td")].forEach((td, i) => expect(td.getAttribute("data-label")).toBe(heads[i]));
    }
  }
}

describe("admin tables on phones", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn(async (url: string) => {
      const path = String(url).split("?")[0];
      return new Response(JSON.stringify({ items: ROWS[path] ?? [], nextCursor: null, total: 1, mode: "all" }), { status: 200 });
    }) as unknown as typeof fetch;
  });

  it("every admin table cell names its column — customer requests", async () => {
    const { container } = render(<MemoryRouter><AdminRequests /></MemoryRouter>);
    await expectLabelledCells(container);
  });

  it("every admin table cell names its column — applications", async () => {
    const { container } = render(<MemoryRouter><AdminApplications /></MemoryRouter>);
    await expectLabelledCells(container);
  });
});
