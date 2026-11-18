import { act, fireEvent, render, screen } from "@testing-library/react";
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

describe("availability: leave ends", () => {
  afterEach(() => vi.useRealTimers());
  it("re-reads presence when the leave is over, enabling the switch without a reload", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: new Date("2026-01-05T10:00:00Z") });
    let me = { available: false, onLeaveUntil: "2026-01-05T10:05:00Z" as string | null };
    const f = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith("/api/presence/me")) return new Response(JSON.stringify(me), { status: 200 });
      if (u.endsWith("/api/queue")) return new Response(JSON.stringify(QUEUE), { status: 200 });
      return new Response("{}", { status: 404 });
    });
    globalThis.fetch = f as unknown as typeof fetch;
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(screen.getByRole("switch", { name: "در دسترس هستم" })).toBeDisabled();
    expect(screen.getByText(/در مرخصی هستی/)).toBeInTheDocument();
    me = { available: false, onLeaveUntil: null };
    await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000); });
    expect(screen.queryByText(/در مرخصی هستی/)).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "در دسترس هستم" })).toBeEnabled();
  });
});

describe("queue load failure (PUX-01)", () => {
  it("shows an error with a retry instead of loading forever, and the retry loads the queue", async () => {
    let failing = true;
    globalThis.fetch = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith("/api/presence/me")) return new Response(JSON.stringify({ available: false, onLeaveUntil: null }), { status: 200 });
      if (u.endsWith("/api/queue")) return failing ? new Response(JSON.stringify({ error: "x" }), { status: 500 }) : new Response(JSON.stringify(QUEUE), { status: 200 });
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText("در حال بارگذاری…")).toBeNull();
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "تلاش دوباره" }));
    expect(await screen.findByText("درخواستی در صف نیست.")).toBeInTheDocument();   // V3p3: the title now sits in the title row, so the error page's h1 is replaced, not kept
    expect(screen.getByRole("heading", { name: "صف درخواست‌ها" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("claim", () => {
  it("posts to /api/queue/:id/claim from the table row", async () => {
    const f = mockServer(async () => new Response(JSON.stringify({ available: false }), { status: 200 }));
    QUEUE.waiting = [{ id: "r7", code: "PC-ZZZ777", type: "remote", category: "شبکه", os: null, tool: null, description: "x", createdAt: new Date().toISOString(), isSample: false, escalationNote: null }];
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "برداشتن" }));
    await vi.waitFor(() => expect(f.mock.calls.some(([u, i]) => String(u).endsWith("/api/queue/r7/claim") && (i as RequestInit).method === "POST")).toBe(true));
  });
});
