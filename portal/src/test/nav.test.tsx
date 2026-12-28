import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { TopBar, TECH_LINKS_APPROVED, TECH_LINKS_PENDING, ADMIN_LINKS } from "../App";
import { homeFor, SessionProvider, type Me } from "../session";

const base: Me = { id: "u1", email: "u@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
  username: null, displayUsername: null, phoneNumber: null, applicationStatus: "approved" };

function renderBar(me: Partial<Me> | null) {
  globalThis.fetch = vi.fn(async () => me
    ? new Response(JSON.stringify({ ...base, ...me }), { status: 200 })
    : new Response(JSON.stringify({ error: "x" }), { status: 401 })) as unknown as typeof fetch;
  return render(<SessionProvider><MemoryRouter><TopBar /></MemoryRouter></SessionProvider>);
}
// Desktop links (customer: header, admin/technician: side menu), then the sign-out button that sits in the header.
const menuTexts = () => [...document.querySelectorAll("nav.desk a, .pv-side nav a, .right button.desk")].sort((a, b) => Number(!!a.closest(".right")) - Number(!!b.closest(".right"))).map((e) => e.textContent);

describe("homeFor", () => {
  it("sends each role to its landing page", () => {
    expect(homeFor({ ...base, applicationStatus: "approved" })).toBe("/technician");
    expect(homeFor({ ...base, applicationStatus: "submitted" })).toBe("/apply");
    expect(homeFor({ ...base, applicationStatus: null })).toBe("/apply");
    expect(homeFor({ ...base, role: "admin", twoFactorEnabled: true, applicationStatus: null })).toBe("/admin/start");
    expect(homeFor({ ...base, role: "admin", twoFactorEnabled: false, applicationStatus: null })).toBe("/admin/totp");
    expect(homeFor({ ...base, role: "customer", applicationStatus: null })).toBe("/customer");
  });
});

describe("TopBar", () => {
  it("shows the name and the full menu for an approved technician", async () => {
    renderBar({});
    expect((await screen.findAllByText("سارا محمدی")).some((e) => e.classList.contains("top-name"))).toBe(true);
    expect(document.querySelector(".brand")!.textContent).toMatch(/پشتیبان پی‌سی/);
    expect(document.querySelector(".who")!.textContent).toMatch(/پرتال\s*·\s*سارا محمدی/);
    expect(menuTexts()).toEqual(["صف درخواست‌ها", "کیف پول من", "مرخصی", "اطلاعات من", "وضعیت همکاری", "درخواست‌های خودم", "خروج"]);
    expect(TECH_LINKS_APPROVED.map((l) => l[1])).toEqual(["صف درخواست‌ها", "کیف پول من", "مرخصی", "اطلاعات من", "وضعیت همکاری"]);
  });

  it("gives a pending technician only the application and the account page", async () => {
    renderBar({ applicationStatus: "submitted" });
    await screen.findAllByText("سارا محمدی");
    expect(menuTexts()).toEqual(["درخواست همکاری", "اطلاعات من", "درخواست‌های خودم", "خروج"]);
    expect(screen.queryByText("مرخصی")).toBeNull();
    expect(TECH_LINKS_PENDING).toHaveLength(2);
  });

  it("adds change requests, leave and account to the admin menu", async () => {
    renderBar({ role: "admin", name: "مدیر", twoFactorEnabled: true, applicationStatus: null });
    expect((await screen.findAllByText("مدیر")).length).toBeGreaterThan(0);
    const nav = within(document.querySelector(".pv-side nav") as HTMLElement);
    for (const t of ["درخواست‌های اصلاح", "مرخصی‌ها", "اطلاعات من"]) expect(nav.getByText(t)).toBeInTheDocument();
    expect(ADMIN_LINKS.map((l) => l[1])).toEqual(expect.arrayContaining(["درخواست‌های اصلاح", "مرخصی‌ها", "اطلاعات من"]));
  });

  it("keeps the customer and signed-out labels", async () => {
    const { unmount } = renderBar({ role: "customer", applicationStatus: null });
    expect(await screen.findByText(/پنل مشتری/)).toBeInTheDocument();
    unmount();
    renderBar(null);
    expect(await screen.findByText(/پرتال کارشناس‌ها/)).toBeInTheDocument();
  });
});
