import { renderHook, waitFor } from "@testing-library/react";
import { useAdminCounts, useAdminQueues } from "../adminCounts";

function serve() {
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url);
    const out = u.includes("reservations") ? { closed: [{ id: "v1" }], waiting: [{ id: "v2" }, { id: "v3" }], home: [{ id: "v4" }] } : u.includes("applications") ? [{ id: "a" }, { id: "b" }] : u.includes("requests?status=new") ? [{ id: "r" }]
      : u.includes("change-requests") ? [{ id: "c1", status: "open" }, { id: "c2", status: "approved" }]
      : [{ id: "l1", status: "pending" }, { id: "l2", status: "approved" }];
    return new Response(JSON.stringify(out), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("useAdminQueues", () => {
  it("returns the counts and the waiting rows from the five queue calls", async () => {
    serve();
    const { result } = renderHook(() => useAdminQueues(true));
    await waitFor(() => expect(Object.keys(result.current.counts)).toHaveLength(5));
    expect(result.current.counts).toEqual({ "/dashboard/office/applications": 2, "/dashboard/office/requests": 1, "/dashboard/office/change-requests": 1, "/dashboard/office/leave": 1, "/dashboard/office/reservations": 3 });
    expect(result.current.rows["/dashboard/office/change-requests"]).toEqual([{ id: "c1", status: "open" }]);
    expect(result.current.rows["/dashboard/office/leave"]).toEqual([{ id: "l1", status: "pending" }]);
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(5);
  });
  it("useAdminCounts still returns the counts only; nothing is fetched when disabled", async () => {
    serve();
    const { result } = renderHook(() => useAdminCounts(false));
    expect(result.current).toEqual({});
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
