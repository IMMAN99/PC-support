import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { TopBar } from "../App";
import { FULL } from "./perms";
import { homeFor, SessionProvider, type Me } from "../session";

const base: Me = { id: "u1", email: "u@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
  username: null, displayUsername: null, phoneNumber: null, applicationStatus: "approved" };

function renderBar(me: Partial<Me> | null) {
  globalThis.fetch = vi.fn(async (url: string) => String(url) === "/api/me/permissions" ? new Response(JSON.stringify(FULL), { status: 200 }) : me
    ? new Response(JSON.stringify({ ...base, ...me }), { status: 200 })
    : new Response(JSON.stringify({ error: "x" }), { status: 401 })) as unknown as typeof fetch;
  return render(<SessionProvider><MemoryRouter><TopBar /></MemoryRouter></SessionProvider>);
}
// The side menu, then the sign-out button that sits in the header.
const menuTexts = () => [...document.querySelectorAll(".pv-side nav a"), ...document.querySelectorAll(".right button.desk")].map((e) => e.textContent);

describe("homeFor", () => {
  it("sends each role to its landing page", () => {
    expect(homeFor({ ...base, applicationStatus: "approved" })).toBe("/dashboard/tech");
    expect(homeFor({ ...base, applicationStatus: "submitted" })).toBe("/dashboard/apply");
    expect(homeFor({ ...base, applicationStatus: null })).toBe("/dashboard/apply");
    expect(homeFor({ ...base, role: "admin", twoFactorEnabled: true, applicationStatus: null })).toBe("/dashboard/office/start");
    expect(homeFor({ ...base, role: "admin", more: true, setup: true, applicationStatus: null })).toBe("/setup");
    expect(homeFor({ ...base, role: "customer", applicationStatus: null })).toBe("/dashboard/my");
  });
});

describe("TopBar", () => {
  it("shows the name and the full menu for an approved technician", async () => {
    renderBar({});
    expect((await screen.findAllByText("سارا محمدی")).some((e) => e.classList.contains("top-name"))).toBe(true);
    expect(document.querySelector(".brand")!.textContent).toMatch(/پشتیبان پی‌سی/);
    expect(document.querySelector(".who")!.textContent).toMatch(/داشبورد\s*·\s*سارا محمدی/);
    expect(menuTexts()).toEqual(["درخواست‌های من", "اعتبار من", "اطلاعات من", "صف درخواست‌ها", "کیف پول من", "پیام‌های دفتر", "مرخصی", "وضعیت همکاری", "خروج"]);
  });

  it("gives a pending technician their own pages and the application, no work page", async () => {
    renderBar({ applicationStatus: "submitted" });
    await screen.findAllByText("سارا محمدی");
    expect(menuTexts()).toEqual(["درخواست‌های من", "اعتبار من", "اطلاعات من", "درخواست همکاری", "خروج"]);
    expect(screen.queryByText("مرخصی")).toBeNull();
  });

  it("adds change requests, leave and account to the admin menu", async () => {
    renderBar({ role: "admin", name: "مدیر", twoFactorEnabled: true, applicationStatus: null });
    expect((await screen.findAllByText("مدیر")).length).toBeGreaterThan(0);
    const nav = within(document.querySelector(".pv-side nav") as HTMLElement);
    for (const t of ["درخواست‌های اصلاح", "مرخصی‌ها", "اطلاعات من"]) expect(await nav.findByText(t)).toBeInTheDocument();
  });

  it("keeps the customer and signed-out labels", async () => {
    const { unmount } = renderBar({ role: "customer", applicationStatus: null });
    expect(await screen.findByText(/داشبورد ·/)).toBeInTheDocument();
    unmount();
    renderBar(null);
    expect(await screen.findByText("داشبورد")).toBeInTheDocument();
  });
});
