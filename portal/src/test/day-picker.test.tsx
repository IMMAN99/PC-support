import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { SessionProvider } from "../session";
import { App } from "../App";
import { DayPicker, type Choice } from "../components/DayPicker";

// 1405-10-05 (Saturday) … 1405-10-30, then the first days of Bahman; the 7th has only the morning
const DAYS = [{ day: "2026-12-26", slots: [0, 1] }, { day: "2026-12-28", slots: [0] }, { day: "2027-01-20", slots: [0, 1] }, { day: "2027-01-23", slots: [1] }];
let days: () => [number, unknown], posts: [string, unknown][], detail: Record<string, unknown>;
const ME = { id: "c1", email: "c@example.test", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false, username: null, displayUsername: null, phoneNumber: "09120000000", applicationStatus: null };
beforeEach(() => {
  days = () => [200, { days: DAYS }]; posts = [];
  detail = { code: "PC-AAA111", type: "onsite", status: "appointment_scheduled", category: "ارتقای رم", description: "x", os: null, tool: null, contactMethod: null, preferredDate: "شنبه، ۵ دی ۱۴۰۵", preferredSlot: "۱۰:۰۰ الی ۱۳:۰۰",
    visitChoice: "office", address: null, publicNote: null, appointment: { kind: "office", at: "2026-12-26T06:30:00Z" }, lostDay: null, canChangeDay: true, canCancel: true, createdAt: "2026-12-20T08:00:00Z", events: [] };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url), json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s });
    if (init?.method === "POST") { posts.push([u, JSON.parse(String(init.body))]); return json({}); }
    if (u.endsWith("/api/office-days")) { const [s, v] = days(); return json(v, s); }
    if (u.endsWith("/api/me")) return json(ME);
    if (u.includes("/api/customer/requests/")) return json(detail);
    return json([]);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);
function Box({ seen }: { seen: (c: Choice | null) => void }) { const [v, set] = useState<Choice | null>(null); return <DayPicker value={v} onChange={(c) => { set(c); seen(c); }} />; }
const page = () => render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/my/requests/PC-AAA111"]}><App /></MemoryRouter></SessionProvider>);

describe("choosing a day at the office", () => {
  it("only open days can be pressed; a day without the chosen slot moves to the one it has", async () => {
    const seen = vi.fn();
    render(<Box seen={seen} />);
    const sat = await screen.findByRole("button", { name: "شنبه ۵ دی" });
    expect(screen.getByRole("button", { name: "یکشنبه ۶ دی، بسته" })).toBeDisabled();
    expect(screen.getByText("دی ۱۴۰۵")).toBeInTheDocument();
    fireEvent.click(sat);
    expect(seen).toHaveBeenLastCalledWith({ day: "2026-12-26", slot: 0 });
    expect(sat).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("radio", { name: "۱۴:۰۰ الی ۱۷:۰۰" }));
    expect(seen).toHaveBeenLastCalledWith({ day: "2026-12-26", slot: 1 });
    fireEvent.click(screen.getByRole("button", { name: "دوشنبه ۷ دی" }));
    expect(seen).toHaveBeenLastCalledWith({ day: "2026-12-28", slot: 0 });
    expect(screen.getByRole("radio", { name: "۱۴:۰۰ الی ۱۷:۰۰" })).toBeDisabled();
  });
  it("goes between the months that have open days, and no further", async () => {
    render(<Box seen={() => {}} />);
    expect(await screen.findByRole("button", { name: "ماه قبل" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "ماه بعد" }));
    expect(screen.getByText("بهمن ۱۴۰۵")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "شنبه ۳ بهمن" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "ماه بعد" })).toBeDisabled();
  });
  it("when the days can't be loaded it says so and tries again", async () => {
    days = () => [500, { message: "Internal server error" }];
    render(<Box seen={() => {}} />);
    const again = await screen.findByRole("button", { name: "دوباره" });
    days = () => [200, { days: DAYS }];
    fireEvent.click(again);
    expect(await screen.findByRole("button", { name: "شنبه ۵ دی" })).toBeEnabled();
  });
});

describe("the customer's own reservation", () => {
  it("a time cancelled by the office: the reason and the calendar are there at once", async () => {
    Object.assign(detail, { appointment: null, lostDay: "2026-12-26", events: [{ toStatus: "appointment_scheduled", createdAt: "2026-12-21T08:00:00Z", byCustomer: false, note: null, timeLost: true }] });
    page();
    expect(await screen.findByText("وقت نوبت به‌خاطر تعطیلی دفتر لغو شد")).toBeInTheDocument();
    expect(screen.getByText("منتظر تعیین وقت")).toBeInTheDocument();
    expect(screen.queryByText("نوبت حضوری هماهنگ شد")).toBeNull();
    expect((await screen.findByText(/نوبتت در شنبه ۵ دی لغو شد/)).textContent).toContain("۰۲۱۸۸۹۷۲۲۱۱");
    fireEvent.click(await screen.findByRole("button", { name: "دوشنبه ۷ دی" }));
    fireEvent.click(screen.getByRole("button", { name: "ثبت روز تازه" }));
    await waitFor(() => expect(posts).toEqual([["/api/customer/requests/PC-AAA111/day", { day: "2026-12-28", slot: 0 }]]));
  });
  it("changing a confirmed time is a choice, and says that the old time goes", async () => {
    page();
    fireEvent.click(await screen.findByRole("button", { name: "تغییر روز نوبت" }));
    expect(await screen.findByText(/وقت فعلی‌ات آزاد می‌شود/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "ثبت روز تازه" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "لغو" })).toBeInTheDocument();
  });
  it("nothing to change or cancel when the server says no; a new wish waits for a call", async () => {
    Object.assign(detail, { canChangeDay: false, canCancel: false });
    const { unmount } = page();
    await screen.findByText("ارتقای رم");
    expect(screen.queryByRole("button", { name: "تغییر روز نوبت" })).toBeNull();
    expect(screen.queryByRole("button", { name: "لغو" })).toBeNull();
    unmount();
    Object.assign(detail, { canChangeDay: true, appointment: null });
    page();
    expect(await screen.findByText(/تا وقتی زمان قطعی نشده، به دفتر نیا/)).toBeInTheDocument();
  });
});
