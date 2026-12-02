import { puzzleResponse } from "./hcPuzzle";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { Forgot } from "../pages/Password";

async function submitForgot() {
  globalThis.fetch = vi.fn(async (url: string) => String(url) === "/api/human-check" ? puzzleResponse() : new Response("{}", { status: 200 })) as unknown as typeof fetch;
  const { container } = render(<MemoryRouter><Forgot /></MemoryRouter>);
  fireEvent.change(container.querySelector("input")!, { target: { value: "a@b.test" } });
  fireEvent.submit(container.querySelector("form")!);
  await screen.findByText(/اگر این ایمیل حساب داشته باشد/);
}

describe("F-14 forgot-password test-version line", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("is hidden in production builds", async () => {
    vi.stubEnv("DEV", false);
    await submitForgot();
    expect(document.body.textContent).not.toContain("نسخهٔ آزمایشی");
  });
  it("is shown in development", async () => {
    vi.stubEnv("DEV", true);
    await submitForgot();
    expect(document.body.textContent).toContain("نسخهٔ آزمایشی");
  });
});
