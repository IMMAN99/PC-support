import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { SessionProvider } from "../session";
import { App } from "../App";

const ME = { id: "a1", email: "md@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true, username: "md", displayUsername: "md", phoneNumber: null, applicationStatus: null };
let days: string[], puts: string[][], actions: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T08:00:00Z") }); // Saturday 5 Dey 1405
  days = ["1405-10-01", "1405-10-12"]; puts = []; actions = ["settings.edit"];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url), json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (u.endsWith("/api/me")) return json(ME);
    if (u.endsWith("/api/me/permissions")) return json({ roles: ["md"], actions });
    if (u.endsWith("/api/admin/settings")) return json({ "office.closed_days": days });
    if (u.endsWith("/api/admin/settings/office.closed_days")) { days = JSON.parse(String(init?.body)).value; puts.push(days); return new Response(null, { status: 204 }); }
    return json([]);
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const show = () => render(<SessionProvider><MemoryRouter initialEntries={["/admin"]}><App /></MemoryRouter></SessionProvider>);

describe("closing the office for a day", () => {
  it("today with one press, another day from the list, and taking one back; past days drop out", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "امروز بسته است" }));
    await waitFor(() => expect(puts).toEqual([["1405-10-05", "1405-10-12"]]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "امروز بسته است" })).toBeNull());
    fireEvent.change(screen.getByRole("combobox", { name: "روز دیگر" }), { target: { value: "1405-10-07" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت تعطیلی" }));
    await waitFor(() => expect(puts[1]).toEqual(["1405-10-05", "1405-10-07", "1405-10-12"]));
    fireEvent.click(await screen.findByRole("button", { name: /حذف تعطیلی شنبه ۵ دی/ }));
    await waitFor(() => expect(puts[2]).toEqual(["1405-10-07", "1405-10-12"]));
  });
  it("offers working days only, and only to the managing director", async () => {
    const { unmount } = show();
    const options = [...(await screen.findByRole("combobox", { name: "روز دیگر" })).querySelectorAll("option")].map((o) => o.textContent ?? "");
    expect(options.some((o) => /پنجشنبه|جمعه/.test(o))).toBe(false);
    expect(options.some((o) => o.includes("یکشنبه ۶ دی"))).toBe(true);
    unmount();
    actions = ["stats.view"];
    show();
    await screen.findByRole("heading", { name: "نمای کلی" });
    await waitFor(() => expect(screen.queryByText("تعطیلی دفتر")).toBeNull());
  });
});
