import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { SessionProvider } from "../session";
import { App } from "../App";

const ME = { id: "a1", email: "md@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true, username: "md", displayUsername: "md", phoneNumber: null, applicationStatus: null };
let days: string[], puts: string[][], actions: string[], booked: number, asked: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T08:00:00Z") }); // Saturday 5 Dey 1405
  days = ["1405-10-01", "1405-10-12"]; puts = []; actions = ["settings.edit"]; booked = 0; asked = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url), json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (u.endsWith("/api/me")) return json(ME);
    if (u.endsWith("/api/me/permissions")) return json({ admin: true, jobs: [], actions });
    if (u.includes("/api/admin/office-days/booked")) { asked.push(decodeURIComponent(u.split("closing=")[1])); return json({ count: booked }); }
    if (u.endsWith("/api/admin/settings")) return json({ "office.closed_days": days });
    if (u.endsWith("/api/admin/settings/office.closed_days")) { days = JSON.parse(String(init?.body)).value; puts.push(days); return new Response(null, { status: 204 }); }
    return json([]);
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const show = () => render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/office"]}><App /></MemoryRouter></SessionProvider>);

describe("closing the office for a day", () => {
  it("today with one press, another day from the list, and taking one back; past days drop out", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "امروز بسته است" }));
    await waitFor(() => expect(puts).toEqual([["1405-10-05", "1405-10-12"]]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "امروز بسته است" })).toBeNull());
    fireEvent.change(screen.getByRole("combobox", { name: "روز" }), { target: { value: "1405-10-07" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت تعطیلی" }));
    await waitFor(() => expect(puts[1]).toEqual(["1405-10-05", "1405-10-07", "1405-10-12"]));
    fireEvent.click(await screen.findByRole("button", { name: /حذف تعطیلی شنبه ۵ دی/ }));
    await waitFor(() => expect(puts[2]).toEqual(["1405-10-07", "1405-10-12"]));
  });
  it("closes from a chosen time on, today or another day; choosing again replaces it", async () => {
    show();
    fireEvent.change(await screen.findByRole("combobox", { name: "روز" }), { target: { value: "1405-10-05" } });
    const from = screen.getByRole("combobox", { name: "از ساعت" });
    const times = [...from.querySelectorAll("option")].map((o) => o.value);
    expect([times[0], times[1], times.at(-1), times.length]).toEqual(["", "10:30", "16:30", 14]);
    fireEvent.change(from, { target: { value: "14:00" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت تعطیلی" }));
    await waitFor(() => expect(puts).toEqual([["1405-10-05T14:00", "1405-10-12"]]));
    expect(asked).toEqual(["1405-10-05T14:00"]);
    expect(await screen.findByText("شنبه ۵ دی، از ساعت ۱۴:۰۰")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "روز" }), { target: { value: "1405-10-05" } });
    fireEvent.change(screen.getByRole("combobox", { name: "از ساعت" }), { target: { value: "15:30" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت تعطیلی" }));
    await waitFor(() => expect(puts[1]).toEqual(["1405-10-05T15:30", "1405-10-12"]));
  });
  it("when people are booked it says how many and closes only after a yes", async () => {
    booked = 4;
    show();
    fireEvent.click(await screen.findByRole("button", { name: "امروز بسته است" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("۴ نفر");
    fireEvent.click(screen.getByRole("button", { name: "انصراف" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(puts).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "امروز بسته است" }));
    fireEvent.click(await screen.findByRole("button", { name: "ببند" }));
    await waitFor(() => expect(puts).toEqual([["1405-10-05", "1405-10-12"]]));
  });
  it("offers working days only, and only to the managing director", async () => {
    const { unmount } = show();
    const options = [...(await screen.findByRole("combobox", { name: "روز" })).querySelectorAll("option")].map((o) => o.textContent ?? "");
    expect(options.some((o) => /پنجشنبه|جمعه/.test(o))).toBe(false);
    expect(options.some((o) => o.includes("یکشنبه ۶ دی"))).toBe(true);
    unmount();
    actions = ["stats.view"];
    show();
    await screen.findByRole("heading", { name: "نمای کلی" });
    await waitFor(() => expect(screen.queryByText("تعطیلی دفتر")).toBeNull());
  });
});
