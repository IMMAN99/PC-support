import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Reset } from "../pages/Password";

// The reset token is a password-equivalent for an hour: it leaves the address bar and history once read (audit C-6),
// and the form still uses it.
describe("password reset link", () => {
  it("removes ?token= from the address bar and still sends it", async () => {
    window.history.replaceState(null, "", "/reset?token=SECRET123");
    const calls: { url: string; body: string }[] = [];
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => { calls.push({ url: String(url), body: String(init?.body) }); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    const { container } = render(<MemoryRouter initialEntries={["/reset?token=SECRET123"]}><Reset /></MemoryRouter>);
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(window.location.pathname).toBe("/reset");
    fireEvent.change(container.querySelector('input[type="password"]')!, { target: { value: "a-long-new-password" } });
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/api/auth/reset-password") && c.body.includes("SECRET123"))).toBe(true));
    expect(screen.queryByText("این پیوند معتبر نیست یا منقضی شده است.")).toBeNull();
  });
});
