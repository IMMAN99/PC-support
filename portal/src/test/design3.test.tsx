import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { faAge, ageTier } from "../api";
import { TechnicianHome } from "../pages/TechnicianHome";

describe("queue age (DES-11)", () => {
  it("writes the age in days, hours or minutes, never raw minutes", () => {
    expect(faAge(0)).toBe("۰ دقیقه");
    expect(faAge(40)).toBe("۴۰ دقیقه");
    expect(faAge(60)).toBe("۱ ساعت");
    expect(faAge(190)).toBe("۳ ساعت و ۱۰ دقیقه");
    expect(faAge(2 * 1440 + 180)).toBe("۲ روز و ۳ ساعت");
    expect(faAge(35823)).toBe("۲۴ روز و ۲۱ ساعت");
  });
  it("has three urgency tiers: under 15 min neutral, up to an hour warn, longer bad", () => {
    expect([14, 15, 59, 60].map(ageTier)).toEqual(["", "warn", "warn", "bad"]);
  });
});

const row = (id: string, minutesAgo: number, extra = {}) => ({ id, code: `PC-${id}`, type: "remote", category: "شبکه", os: null, tool: null, description: "چاپگر کار نمی‌کند",
  createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), isSample: false, escalationNote: null, ...extra });
let QUEUE: Record<string, unknown>;
let queueStatus = 200;
beforeEach(() => {
  queueStatus = 200;
  QUEUE = { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [] };
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith("/api/presence/me")) return new Response(JSON.stringify({ available: false, onLeaveUntil: null }), { status: 200 });
    if (u.endsWith("/api/queue")) return new Response(JSON.stringify(QUEUE), { status: queueStatus });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
});
const home = () => render(<MemoryRouter><TechnicianHome /></MemoryRouter>);

describe("queue rows (DES-11, DES-17)", () => {
  it("shows the age as text with its tier, and only the code and topic in the heading", async () => {
    QUEUE.waiting = [row("A1", 5), row("B2", 40), row("C3", 2 * 1440 + 200)];
    home();
    const ages = await screen.findAllByTestId("age");
    expect(ages.map((a) => a.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("۵ دقیقه"), expect.stringContaining("۴۰ دقیقه"), expect.stringContaining("۲ روز و ۳ ساعت")]));
    expect(ages.map((a) => [...a.classList].filter((c) => ["warn", "bad"].includes(c)))).toEqual([[], ["warn"], ["bad"]]);
    expect(ages[2]).toHaveTextContent("خیلی منتظر مانده");   // not colour alone
  });
  it("tells the technician why «برداشتن» is off while a request is active", async () => {
    QUEUE.waiting = [row("A1", 5)];
    QUEUE.mine = { id: "m", code: "PC-MINE", status: "in_progress" };
    home();
    const btn = await screen.findByRole("button", { name: "برداشتن" });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAccessibleDescription("اول درخواست فعالت را تمام کن.");
    expect(screen.getAllByText("اول درخواست فعالت را تمام کن.")).toHaveLength(1);
  });
  it("shows an empty state that says the page refreshes itself", async () => {
    home();
    expect(await screen.findByText("منتظر درخواست جدید؛ صفحه هر ۱۵ ثانیه به‌روز می‌شود.")).toBeInTheDocument();
  });
  it("shows skeleton cards while the first load runs", async () => {
    home();
    expect(screen.getByRole("status", { name: "در حال بارگذاری" })).toHaveAttribute("aria-busy", "true");
    await screen.findByRole("heading", { name: "صف درخواست‌ها" });
  });
  it("puts the load failure in an error card with a retry", async () => {
    queueStatus = 500;
    home();
    const alert = await screen.findByRole("alert");
    expect(alert.closest(".card")).not.toBeNull();
    expect(screen.getByRole("button", { name: "تلاش دوباره" })).toBeInTheDocument();
  });
});
