import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { TechnicianHome } from "../pages/TechnicianHome";

let QUEUE: Record<string, unknown> = {};
beforeEach(() => { QUEUE = { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [] }; });

function mockServer(heartbeat: () => Promise<Response>) {
  const f = vi.fn(async (url: string, _init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/api/presence/me")) return new Response(JSON.stringify({ available: false, onLeaveUntil: null }), { status: 200 });
    if (u.endsWith("/api/presence/heartbeat")) return heartbeat();
    if (u.endsWith("/api/queue")) return new Response(JSON.stringify(QUEUE), { status: 200 });
    return new Response("{}", { status: 404 });
  });
  globalThis.fetch = f as unknown as typeof fetch;
  return f;
}

describe("availability switch", () => {
  it("starts off and turns on only after the server says so", async () => {
    const f = mockServer(async () => new Response(JSON.stringify({ available: true }), { status: 200 }));
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    const sw = await screen.findByRole("switch", { name: "در دسترس هستم" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw);
    expect(await screen.findByText("در دسترس هستی؛ روی سایت جزو کارشناس‌های آنلاین شمرده می‌شوی.")).toBeInTheDocument();
    expect(sw).toHaveAttribute("aria-checked", "true");
    const call = f.mock.calls.find(([u]) => String(u).endsWith("/api/presence/heartbeat"))!;
    expect((call[1] as RequestInit).body).toBe('{"available":true}');
  });

  it("stays off and says so when the server fails", async () => {
    mockServer(async () => { throw new TypeError("network down"); });
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    const sw = await screen.findByRole("switch", { name: "در دسترس هستم" });
    fireEvent.click(sw);
    expect(await screen.findByText("ارتباط با سرور برقرار نشد؛ وضعیتت ممکن است به‌روز نباشد.")).toBeInTheDocument();
    expect(sw).toHaveAttribute("aria-checked", "false");
  });
});

describe("queue strip", () => {
  it("keeps «نوبت‌های حضوری من» as a heading", async () => {
    mockServer(async () => new Response(JSON.stringify({ available: false }), { status: 200 }));
    QUEUE.appointments = [{ id: "r9", code: "PC-AAA111", appointmentKind: "office", appointmentAt: "2026-10-22T07:30:00Z" }];
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "نوبت‌های حضوری من" })).toBeInTheDocument();
  });
});
