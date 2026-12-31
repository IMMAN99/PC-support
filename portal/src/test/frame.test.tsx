import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FULL } from "./perms";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";
import { ThemeToggle } from "../components/ui";

describe("theme switch", () => {
  afterEach(() => { localStorage.clear(); document.documentElement.removeAttribute("data-theme"); });

  it("cycles auto → light → dark and reads old values", () => {
    localStorage.setItem("portal-theme", "dark");
    const { unmount } = render(<ThemeToggle />);
    const btn = screen.getByRole("button", { name: "حالت نمایش: تیره" });
    expect(btn).toHaveClass("icon-btn");
    expect(btn.querySelector("svg")).not.toBeNull();
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    fireEvent.click(btn);
    expect(screen.getByRole("button", { name: "حالت نمایش: خودکار" })).toBeInTheDocument();
    expect(document.documentElement).not.toHaveAttribute("data-theme");
    unmount();

    localStorage.setItem("portal-theme", "blue");
    render(<ThemeToggle />);
    expect(screen.getByRole("button", { name: "حالت نمایش: خودکار" })).toBeInTheDocument();
    expect(document.documentElement).not.toHaveAttribute("data-theme");
  });
});

describe("admin phone menu", () => {
  beforeEach(() => {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (String(url).endsWith("/api/me")) return new Response(JSON.stringify(
        { id: "a1", email: "admin@example.test", name: "مدیر", role: "admin", isSenior: false, twoFactorEnabled: true }), { status: 200 });
      if (String(url).endsWith("/api/me/permissions")) return new Response(JSON.stringify(FULL), { status: 200 });
      if (String(url).endsWith("/search")) return new Response(JSON.stringify({ items: [], nextCursor: null, total: 0, mode: "all" }), { status: 200 });
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
  });

  it("opens, closes on link click and on Escape", async () => {
    render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/office/requests"]}><App /></MemoryRouter></SessionProvider>);
    const menuBtn = await screen.findByRole("button", { name: "منو" });
    expect(menuBtn).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menuBtn);
    expect(menuBtn).toHaveAttribute("aria-expanded", "true");
    const menu = document.getElementById("adminMenu")!;
    expect(menu).not.toHaveAttribute("hidden");
    const link = await waitFor(() => { const a = [...menu.querySelectorAll("a")].find((a) => a.textContent === "گزارش فعالیت"); expect(a).toBeTruthy(); return a!; }); // office links come with the permissions
    await act(async () => { fireEvent.click(link); });
    await waitFor(() => expect(menuBtn).toHaveAttribute("aria-expanded", "false"));
    expect(menu).toHaveAttribute("hidden");

    fireEvent.click(menuBtn);
    expect(menuBtn).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menuBtn).toHaveAttribute("aria-expanded", "false");
  });

  it("gives focus back to the menu button after Escape", async () => {
    render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/office/requests"]}><App /></MemoryRouter></SessionProvider>);
    const menuBtn = await screen.findByRole("button", { name: "منو" });
    fireEvent.click(menuBtn);
    const link = [...document.getElementById("adminMenu")!.querySelectorAll("a")][0];
    link.focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(menuBtn);
  });
});
