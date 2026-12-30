import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { ApiError } from "../api";
import { ErrorNote } from "../components/ui";
import { puzzleResponse } from "./hcPuzzle";
import { SessionProvider } from "../session";

const NOTICE = /برای شروع کار، اول شمارهٔ موبایلت را تأیید کن/;
let needed = true;
beforeEach(() => {
  needed = true;
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url), json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (u === "/api/human-check") return puzzleResponse();
    if (u.endsWith("/api/me")) return json({ id: "a1", email: "s@example.test", name: "پشتیبانی", role: "admin", isSenior: false, twoFactorEnabled: true, phoneNumber: needed ? null : "09120000002", numberNeeded: needed });
    if (u.endsWith("/api/me/permissions")) return json({ admin: false, jobs: [], actions: needed ? [] : ["requests.view_all"] });
    if (u.endsWith("/phone-number/verify")) { needed = false; return json({ status: true }); }
    if (u.endsWith("/api/messages")) return json({ unread: 0, items: [] });
    return json([]);
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);

it.each(["/dashboard/office/start", "/dashboard/office", "/dashboard/office/requests"])("staff without a confirmed number are sent from %s to the number form, and in once it is confirmed", async (path) => {
  show(path);
  expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "درخواست‌های مشتری" })).toBeNull();
  fireEvent.change(screen.getByLabelText("شمارهٔ موبایل"), { target: { value: "09120000002" } });
  fireEvent.click(screen.getByRole("button", { name: "ارسال کد" }));
  fireEvent.change(await screen.findByLabelText("کد پیامک"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "تأیید شماره" }));
  await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
  expect((await screen.findAllByRole("link", { name: /درخواست‌های مشتری/ })).length).toBeGreaterThan(0);
  expect(screen.getByRole("link", { name: "رفتن به کارها" })).toHaveAttribute("href", "/dashboard/office/start");
});
it("a refusal says what to do", () => {
  render(<ErrorNote error={new ApiError(403, "POLICY_DENIED:number-not-confirmed", null)} />);
  expect(screen.getByRole("alert")).toHaveTextContent("اول شمارهٔ موبایلت را در «اطلاعات من» تأیید کن.");
});
