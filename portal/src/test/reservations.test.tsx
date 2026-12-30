import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { SessionProvider } from "../session";
import { App } from "../App";

const ME = { id: "s1", email: "s@example.test", name: "پشتیبان", role: "admin", isSenior: false, twoFactorEnabled: true, username: "s", displayUsername: "s", phoneNumber: null, applicationStatus: null };
const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, code: `PC-${id}`, status: "appointment_scheduled", category: "ارتقای رم", customerName: "سارا", hasPhone: true, assignee: { id: "t1", name: "رضا" },
  appointmentAt: null, preferredDay: null, preferredDate: null, preferredSlot: null, lostDay: null, lostSmsFailed: false, byCustomer: false, ...extra });
const FULL = { closed: [row("A1", { appointmentAt: "2026-12-26T06:30:00Z" })],
  waiting: [row("B1", { lostDay: "2026-12-26", lostSmsFailed: true }), row("B2", { byCustomer: true, preferredDay: "2026-12-28", preferredDate: "دوشنبه، ۷ دی ۱۴۰۵", preferredSlot: "۱۰:۰۰ الی ۱۳:۰۰" }),
    row("B3", { status: "new", assignee: null, preferredDay: "2026-12-26", preferredDate: "شنبه، ۵ دی ۱۴۰۵" })],
  home: [row("C1", { appointmentAt: "2026-12-26T10:30:00Z" })] };
let posts: [string, unknown][];
function open(list: unknown = FULL, actions = ["requests.view_all", "reservations.handle"], at = "/dashboard/office/reservations") {
  posts = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url), json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s });
    if (init?.method === "POST") { posts.push([u, JSON.parse(String(init.body))]); return json(u.endsWith("/phone") ? { customerPhone: "09121234567" } : {}); }
    if (u.endsWith("/api/me")) return json(ME);
    if (u.endsWith("/api/me/permissions")) return json({ admin: false, jobs: [], actions });
    if (u.endsWith("/api/admin/reservations")) return json(list);
    return json([]);
  }) as unknown as typeof fetch;
  return render(<SessionProvider><MemoryRouter initialEntries={[at]}><App /></MemoryRouter></SessionProvider>);
}
afterEach(cleanup);
const card = async (code: string) => (await screen.findByText(code)).closest("li") as HTMLElement;

describe("reservations page of customer service", () => {
  it("shows who to call, who waits for a time and the home visits of a closed day", async () => {
    open();
    const a = await card("PC-A1");
    expect(a.textContent).toContain("شنبه ۵ دی"); expect(a.textContent).toContain("۱۰:۰۰");
    expect((await card("PC-B1")).textContent).toContain("پیامک نرفت");
    expect((await card("PC-B2")).textContent).toContain("دوشنبه، ۷ دی ۱۴۰۵");
    const c = await card("PC-C1");
    expect(within(c).queryAllByRole("button")).toHaveLength(0);
    cleanup();
    open({ closed: [], waiting: [], home: [] });
    expect(await screen.findByText("هیچ نوبتی در روز تعطیل نیست.")).toBeTruthy();
    expect(screen.getByText("کسی منتظر وقت نیست.")).toBeTruthy();
  });
  it("the number is asked for, not shown at once", async () => {
    open();
    const a = await card("PC-A1");
    expect(a.textContent).not.toContain("0912");
    fireEvent.click(within(a).getByRole("button", { name: "نمایش شماره" }));
    expect((await within(a).findByRole("link", { name: /۰۹۱۲۱۲۳۴۵۶۷|09121234567/ })).getAttribute("href")).toBe("tel:09121234567");
    expect(posts).toEqual([["/api/requests/A1/phone", {}]]);
  });
  it("a new time is sent in Tehran time", async () => {
    open();
    const a = await card("PC-A1");
    fireEvent.click(within(a).getByRole("button", { name: "وقت تازه" }));
    fireEvent.change(within(a).getByLabelText(/تاریخ/), { target: { value: "۱۴۰۵/۱۰/۰۷" } });
    fireEvent.change(within(a).getByLabelText(/ساعت/), { target: { value: "11:00" } });
    fireEvent.click(within(a).getByRole("button", { name: "ثبت وقت" }));
    await waitFor(() => expect(posts).toEqual([["/api/admin/reservations/A1/time", { at: "2026-12-28T07:30:00.000Z" }]]));
  });
  it("«جواب نداد» says that an SMS goes and asks first; a row without a time doesn't have it", async () => {
    open();
    fireEvent.click(within(await card("PC-A1")).getByRole("button", { name: "جواب نداد" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("پیامک");
    expect(posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "لغو وقت و فرستادن پیامک" }));
    await waitFor(() => expect(posts).toEqual([["/api/admin/reservations/A1/no-answer", {}]]));
    expect(within(await card("PC-B2")).queryByRole("button", { name: "جواب نداد" })).toBeNull();
  });
  it("without a technician there is no time button, and the row says why", async () => {
    open();
    const b = await card("PC-B3");
    expect(within(b).queryByRole("button", { name: "وقت تازه" })).toBeNull();
    expect(b.textContent).toContain("اول باید کارشناس داشته باشد");
  });
  it("a refused action shows why and brings the list up to date", async () => {
    open();
    const a = await card("PC-A1"), real = globalThis.fetch;
    globalThis.fetch = vi.fn(async (u: string, i?: RequestInit) => i?.method === "POST" ? new Response(JSON.stringify({ message: "STATUS_CHANGED" }), { status: 409 })
      : String(u).endsWith("/api/admin/reservations") ? new Response(JSON.stringify({ closed: [], waiting: [], home: [] }), { status: 200 }) : real(u, i)) as unknown as typeof fetch;
    fireEvent.click(within(a).getByRole("button", { name: "جواب نداد" }));
    fireEvent.click(await screen.findByRole("button", { name: "لغو وقت و فرستادن پیامک" }));
    await waitFor(() => expect(screen.queryByText("PC-A1")).toBeNull());
    expect(screen.getByRole("alert")).toBeTruthy();
  });
  it("the menu counts people to handle, and only for those who may", async () => {
    open(FULL, undefined, "/dashboard/office");
    await waitFor(() => expect([...document.querySelectorAll('a[href="/dashboard/office/reservations"] .menu-count')].map((e) => e.textContent)).toContain("۴"));
    cleanup();
    open(FULL, ["requests.view_all"], "/dashboard/office");
    await waitFor(() => expect(document.querySelector('a[href="/dashboard/office/requests"]')).toBeTruthy());
    await waitFor(() => expect(document.querySelector('a[href="/dashboard/office/reservations"]')).toBeNull());
  });
});
