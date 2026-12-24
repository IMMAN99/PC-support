import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { RouteMenu } from "../components/RouteMenu";
import { AdminOnsite } from "../pages/AdminOnsite";

const phone = (ua: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
const openMenu = () => { render(<><RouteMenu lat={35.7} lng={51.4} /><p>بیرون</p></>); const b = screen.getByRole("button", { name: "مسیریابی" }); b.focus(); fireEvent.click(b); return b; };
const links = () => screen.getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("«مسیریابی»: the worker picks the app", () => {
  it("a computer gets the four services, with the place only", () => {
    phone("Mozilla/5.0 (Windows NT 10.0)"); openMenu();
    expect(links()).toEqual([
      ["نشان", "https://nshn.ir/?lat=35.7&lng=51.4"],
      ["بلد", "https://balad.ir/location?latitude=35.7&longitude=51.4&zoom=16"],
      ["Waze", "https://waze.com/ul?ll=35.7,51.4&navigate=yes"],
      ["Google Maps", "https://www.google.com/maps/dir/?api=1&destination=35.7,51.4"],
    ]);
    for (const a of screen.getAllByRole("link")) { expect(a.getAttribute("target")).toBe("_blank"); expect(a.getAttribute("rel")).toBe("noopener noreferrer"); }
  });
  it("an Android phone can hand over to any map app it has", () => {
    phone("Mozilla/5.0 (Linux; Android 14)"); openMenu();
    expect(links().at(-1)).toEqual(["برنامه‌های دیگر گوشی", "geo:0,0?q=35.7,51.4"]);
  });
  it("an iPhone gets Apple Maps and Neshan's app link", () => {
    phone("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)"); openMenu();
    expect(links()[0]).toEqual(["نشان", "neshan://?ll=35.7,51.4"]);
    expect(links().at(-1)).toEqual(["Apple Maps", "https://maps.apple.com/?daddr=35.7,51.4"]);
  });
  it("copies the place, and shows it when the browser refuses", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    openMenu();
    fireEvent.click(screen.getByRole("button", { name: "کپی مختصات" }));
    expect(writeText).toHaveBeenCalledWith("35.7,51.4");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("کپی شد"));
    writeText.mockRejectedValueOnce(new Error("no"));
    fireEvent.click(screen.getByRole("button", { name: "کپی مختصات" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("35.7,51.4"));
  });
  it("closes with Escape (focus goes back) and with a tap outside", () => {
    const b = openMenu();
    expect(b.getAttribute("aria-expanded")).toBe("true");
    screen.getAllByRole("link")[0].focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryAllByRole("link")).toHaveLength(0); expect(document.activeElement).toBe(b);
    fireEvent.click(b); fireEvent.pointerDown(screen.getByText("بیرون"));
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
  it("the visits list shows it only for a request with a place", async () => {
    const row = (code: string, lat: number | null) => ({ id: code, code, status: "new", category: "x", description: "y", customerName: "سارا", address: "تهران", preferredDate: null, preferredSlot: null, visitChoice: "visit",
      appointmentAt: null, appointmentNote: null, isSample: false, assignee: null, locationLat: lat, locationLng: lat && 51.4 });
    globalThis.fetch = vi.fn(async (u: string) => new Response(JSON.stringify(String(u).endsWith("/onsite") ? [row("PC-A", 35.7), row("PC-B", null)] : []))) as unknown as typeof fetch;
    render(<MemoryRouter><AdminOnsite /></MemoryRouter>);
    await screen.findByText("PC-A");
    expect(screen.getAllByRole("button", { name: "مسیریابی" })).toHaveLength(1);
    expect(screen.getByText("PC-A").closest("li")!.textContent).toContain("مسیریابی");
  });
});
