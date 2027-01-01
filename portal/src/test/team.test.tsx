import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const ME = { id: "o1", email: "o@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true, username: "o", displayUsername: "o", phoneNumber: "09120000000", applicationStatus: null };
const TECH = { ...ME, id: "t1", name: "سارا", role: "technician", applicationStatus: "approved" };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const person = (id: string, name: string, o: object = {}) => ({ id, name, staff: false, isSenior: false, state: "offline", leaveUntil: null, job: null, freeSince: null, lastSeenAt: null, notTaken: 0, daysOff: [5], dayOff: false, hasPhone: true, unread: 0, ...o });
const TEAM = { waiting: { count: 3, oldestAt: ago(75) }, free: 1, people: [
  person("t1", "سارا محمدی", { isSenior: true, state: "busy", job: { id: "r1", code: "PC-AAAAAA", since: ago(20) }, lastSeenAt: ago(0) }),
  person("t2", "علی رضایی", { state: "available", freeSince: ago(12), lastSeenAt: ago(0), notTaken: 2, unread: 3 }),
  person("s1", "همکار دفتر", { staff: true, state: "away", daysOff: null, hasPhone: false }),
  person("t3", "رضا", { state: "day_off", dayOff: true }),
], stopped: [{ id: "t9", name: "کارشناس پیشین", unread: 0 }] };
type Call = { at: string; body: unknown };
let me: object, actions: string[], routes: Record<string, () => [number, unknown]>, calls: Call[];
const called = (at: string) => calls.filter((c) => c.at === at);
beforeEach(() => {
  me = ME; actions = ["team.contact", "requests.view_all", "requests.assign"]; calls = [];
  routes = {
    "GET /api/me": () => [200, me], "GET /api/me/permissions": () => [200, { admin: false, jobs: [], actions }],
    "GET /api/admin/team": () => [200, TEAM],
    "POST /api/admin/team/t2/phone": () => [200, { phone: "09121234567" }],
    "GET /api/admin/requests?status=new": () => [200, [{ id: "q1", code: "PC-BBBBBB", type: "remote", category: "شبکه" }]],
    "GET /api/admin/requests?status=escalated": () => [200, [{ id: "q2", code: "PC-CCCCCC", type: "remote", category: "چاپگر" }]],
    "POST /api/admin/requests/q1/assign": () => [200, { id: "q1", status: "assigned" }],
  };
  globalThis.fetch = vi.fn(async (u: string, init?: RequestInit) => {
    const at = `${init?.method ?? "GET"} ${u}`;
    calls.push({ at, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const [status, body] = routes[at]?.() ?? [200, []];
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
});
afterEach(() => { vi.useRealTimers(); });
const show = (path = "/dashboard/office/team") => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const row = async (name: string) => (await screen.findByText(name, { selector: "td strong" })).closest("tr")!;

describe("the team page", () => {
  it("says who is here, what they do, since when they are free, and what they didn't take; free people first", async () => {
    const { container } = show();
    const sara = await row("سارا محمدی"), ali = await row("علی رضایی");
    expect(sara).toHaveTextContent("ارشد"); expect(sara).toHaveTextContent("مشغول"); expect(sara).toHaveTextContent("PC-AAAAAA"); expect(sara).toHaveTextContent("۲۰ دقیقه");
    expect(ali).toHaveTextContent("در دسترس"); expect(ali).toHaveTextContent("آزاد از ۱۲ دقیقه پیش"); expect(ali).toHaveTextContent("۲");
    expect(await row("همکار دفتر")).toHaveTextContent("دفتر");
    expect([...container.querySelectorAll("tbody td strong")].map((e) => e.textContent)).toEqual(["علی رضایی", "سارا محمدی", "همکار دفتر", "رضا"]);
    expect(screen.getByText("۳ درخواست در صف")).toBeInTheDocument();
    expect(screen.getByText("قدیمی‌ترین: ۱ ساعت و ۱۵ دقیقه")).toBeInTheDocument();
    expect(screen.getByText("۱ نفر آزاد")).toBeInTheDocument();
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });
  it("the number appears only after «تماس», and keyboard users land on it", async () => {
    show();
    const ali = await row("علی رضایی");
    expect(document.body.innerHTML).not.toContain("0912123");
    fireEvent.click(within(ali).getByRole("button", { name: /^تماس/ }));
    const link = await within(ali).findByRole("link", { name: /۰۹۱۲۱۲۳۴۵۶۷/ });
    expect(link).toHaveAttribute("href", "tel:09121234567"); expect(link).toHaveFocus();
    expect(within(await row("همکار دفتر")).queryByRole("button", { name: /^تماس/ })).toBeNull();
  });
  it("«واگذاری» sends a waiting request to that person; not beside somebody busy", async () => {
    show();
    const ali = await row("علی رضایی");
    expect(within(await row("سارا محمدی")).queryByRole("button", { name: /^واگذاری/ })).toBeNull();
    fireEvent.click(within(ali).getByRole("button", { name: /^واگذاری/ }));
    const pick = await screen.findByLabelText("درخواست");
    await waitFor(() => expect([...(pick as HTMLSelectElement).options]).toHaveLength(3));
    fireEvent.change(pick, { target: { value: "q1" } });
    fireEvent.click(screen.getByRole("button", { name: "سپردن" }));
    expect(await screen.findByText("درخواست به علی رضایی سپرده شد.")).toBeInTheDocument();
    expect(called("POST /api/admin/requests/q1/assign")[0].body).toEqual({ technicianId: "t2" });
  });
  it("without the right to assign there is no such button and no list of requests is asked", async () => {
    actions = ["team.contact"]; show();
    await row("علی رضایی");
    expect(screen.queryByRole("button", { name: /^واگذاری/ })).toBeNull();
    expect(calls.some((c) => c.at.startsWith("GET /api/admin/requests"))).toBe(false);
    expect(screen.queryByRole("link", { name: "PC-AAAAAA" })).toBeNull(); // may not open the request either
  });
  it("days off of a technician can be changed here; office staff have none", async () => {
    routes["PUT /api/admin/team/t2/days-off"] = () => [200, { days: [4, 5] }];
    show();
    expect(within(await row("همکار دفتر")).queryByRole("button", { name: /^روزهای تعطیل/ })).toBeNull();
    fireEvent.click(within(await row("علی رضایی")).getByRole("button", { name: /^روزهای تعطیل/ }));
    expect(screen.getByLabelText("جمعه")).toBeChecked();
    fireEvent.click(screen.getByLabelText("پنجشنبه"));
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ روزهای تعطیل" }));
    await waitFor(() => expect(called("PUT /api/admin/team/t2/days-off")[0]?.body).toEqual({ days: [5, 4] }));
  });
  it("«پیام» opens the technician's chat and says how many are new; not for office staff; a stopped one's chat is still there", async () => {
    show();
    const link = within(await row("علی رضایی")).getByRole("link", { name: "پیام علی رضایی (۳ تازه)" });
    expect(link).toHaveAttribute("href", "/dashboard/office/team/t2");
    expect(within(await row("همکار دفتر")).queryByRole("link", { name: /^پیام/ })).toBeNull();
    expect(screen.getByRole("link", { name: "کارشناس پیشین" })).toHaveAttribute("href", "/dashboard/office/team/t9");
  });
  it("asks again every 15 seconds while the page is seen", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(); await row("علی رضایی");
    const n = called("GET /api/admin/team").length;
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(called("GET /api/admin/team").length).toBe(n + 1);
  });
  it("is closed to a technician and to staff without the job", async () => {
    me = TECH; const { unmount } = show();
    expect(await screen.findByRole("heading", { name: "به این بخش دسترسی نداری." })).toBeInTheDocument();
    unmount(); me = ME; actions = ["requests.view_all", "requests.assign", "requests.work"]; show();
    expect(await screen.findByRole("heading", { name: "به این بخش دسترسی نداری." })).toBeInTheDocument();
    expect(called("GET /api/admin/team")).toHaveLength(0);
  });
});

describe("the technician's own days off", () => {
  it("on the leave page: shown, changed and saved", async () => {
    me = TECH;
    routes["GET /api/technician/days-off"] = () => [200, { days: [5] }];
    routes["PUT /api/technician/days-off"] = () => [200, { days: [] }];
    show("/dashboard/tech/leave");
    fireEvent.click(await screen.findByLabelText("جمعه"));
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ روزهای تعطیل" }));
    expect(await screen.findByText("روزهای تعطیل ذخیره شد.")).toBeInTheDocument();
    expect(called("PUT /api/technician/days-off")[0].body).toEqual({ days: [] });
  });
});
