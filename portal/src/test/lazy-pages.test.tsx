import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

// an old tab after a new deploy: the file with these pages is gone
vi.mock("../pages/customerPages", () => { throw new Error("Failed to fetch dynamically imported module"); });

const ME = { id: "c1", email: "c@test.example", name: "علی", role: "customer", isSenior: false, twoFactorEnabled: false, username: null, displayUsername: null, phoneNumber: "09120000000", applicationStatus: null };

it("a page file that cannot load shows a note with a reload, never a blank page", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});   // React logs the caught error
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  globalThis.fetch = vi.fn(async (url: string) => new Response(JSON.stringify(String(url) === "/api/me" ? ME : {}), { status: 200 })) as unknown as typeof fetch;
  render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/my"]}><App /></MemoryRouter></SessionProvider>);
  expect(await screen.findByRole("alert")).toHaveTextContent("مشکلی پیش آمد؛ دوباره امتحان کن.");
  fireEvent.click(screen.getByRole("button", { name: "تلاش دوباره" }));
  expect(reload).toHaveBeenCalled();
});
