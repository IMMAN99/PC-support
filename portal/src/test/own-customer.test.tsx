import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const BASE = { id: "w1", email: "w@example.test", name: "سارا کریمی", isSenior: false, username: "sara", displayUsername: "sara", phoneNumber: "09120000000" };
const TECH = { ...BASE, role: "technician", twoFactorEnabled: false, applicationStatus: "approved" };
const ADMIN = { ...BASE, role: "admin", twoFactorEnabled: true, applicationStatus: null };
function serve(me: object, more: Record<string, unknown> = {}) {
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url).split("?")[0];
    const hit = more[u] ?? (u === "/api/me" ? me : u === "/api/me/permissions" ? { admin: true, jobs: [], actions: ["staff.manage_admins", "staff.grant_role"] }
      : u === "/api/customer/credits" ? { creditToman: 7000, confirmHours: 48, inProcess: [], available: 40, held: 0, heldForJobs: 0, cashable: 0, lots: [], history: [], payments: [], cashouts: [] }
      : u === "/api/technician/account" ? { profile: { skills: [], tools: [], onSite: false, serviceArea: null, preferredHours: null }, changeRequests: [] } : []);
    return new Response(JSON.stringify(hit), { status: 200 });
  }) as unknown as typeof fetch;
}
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);

describe("a worker's own requests and credits", () => {
  for (const [who, me] of [["technician", TECH], ["admin", ADMIN]] as const) {
    it(`${who}: the menu has the link and the pages open`, async () => {
      serve(me);
      show("/dashboard/my");
      expect(await screen.findByRole("heading", { level: 1, name: /سلام/ })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "منو" }));
      const own = [...document.querySelectorAll("#adminMenu a")].slice(0, 3);
      expect(own.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["درخواست‌های من", "/dashboard/my"], ["اعتبار من", "/dashboard/my/credits"], ["اطلاعات من", "/dashboard/my/info"]]);
      expect(document.querySelector(".hdr-cta")).toHaveAttribute("href", "/dashboard/my/new");
    });
    it(`${who}: /customer/info leads to their own details`, async () => {
      serve(me);
      show("/dashboard/my/info");
      expect(await screen.findByRole("heading", { name: "نام کاربری" })).toBeInTheDocument();
    });
  }

  it("a customer's menu has their own pages only", async () => {
    serve({ ...BASE, role: "customer", twoFactorEnabled: false, applicationStatus: null });
    show("/dashboard/my");
    await screen.findByRole("heading", { level: 1, name: /سلام/ });
    expect(document.querySelectorAll("#adminMenu a")).toHaveLength(3);
  });
});

describe("only an owner changes admins", () => {
  const row = (id: string, name: string, x: object) => ({ id, name, email: `${id}@example.test`, twoFactorEnabled: true, banned: false, createdAt: "2026-12-01T00:00:00Z", phoneConfirmed: true, isOwner: false, isAdmin: false, ...x });
  const lists = {
    "/api/admin/admins": [row("o1", "مالک یک", { isOwner: true, isAdmin: true }), row("m1", "مدیر دو", { isAdmin: true }), row("s1", "پشتیبان سه", {})],
    "/api/admin/staff": [{ userId: "o1", name: "مالک یک", isAdmin: true, jobs: [], isOwner: true }, { userId: "m1", name: "مدیر دو", isAdmin: true, jobs: [], isOwner: false }, { userId: "s1", name: "پشتیبان سه", isAdmin: false, jobs: ["requests.view_all"], isOwner: false }],
  };
  const canRemove = async (name: string) => !!within((await screen.findByRole("cell", { name: new RegExp(name) })).closest("tr")!).queryByRole("button", { name: "برداشتن دسترسی" });
  for (const [owner, expected] of [[false, [false, false, true]], [true, [false, true, true]]] as const) {
    it(owner ? "an owner can, except for owners" : "an admin can't", async () => {
      serve({ ...ADMIN, isOwner: owner }, lists);
      show("/dashboard/office/admins");
      expect([await canRemove("مالک یک"), await canRemove("مدیر دو"), await canRemove("پشتیبان سه")]).toEqual(expected);
      const card = (await screen.findByRole("heading", { name: "دسترسی‌ها" })).closest("form")!;
      const pick = within(card).getByLabelText("نفر");
      await waitFor(() => expect(within(pick).getAllByRole("option")).toHaveLength(4));
      expect(within(pick).getByRole("option", { name: /مالک یک/ })).toBeDisabled();
      fireEvent.change(pick, { target: { value: "s1" } });
      const box = within(card).getByRole("checkbox", { name: "مدیر کل" });
      if (owner) expect(box).toBeEnabled(); else expect(box).toBeDisabled();
    });
  }
});

describe("a step the same person prepared or approved", () => {
  const money = { credits: 60, amountToman: 420000, sheba: "IR820540102680020817909002", holderName: "x", createdAt: "2026-12-24T08:00:00Z", preparedBy: "w1", approvedBy: "w1", customerName: "x", customerPhone: null, technicianName: "x", technicianId: "t9" };
  const pages: [string, string, object[], number][] = [
    ["/dashboard/office/adjustments", "/api/admin/adjustments", [{ ...money, id: "a1", kind: "goodwill", reason: "x", status: "prepared" }], 1],
    ["/dashboard/office/cashouts", "/api/admin/cashouts", [{ ...money, id: "c1", status: "prepared" }, { ...money, id: "c2", status: "approved" }], 2],
    ["/dashboard/office/payouts", "/api/admin/payouts", [{ ...money, id: "p1", status: "prepared" }, { ...money, id: "p2", status: "approved" }], 2],
  ];
  for (const [page, url, rows, buttons] of pages) it(`${page}: only an owner gets the button (and then the skip dialog)`, async () => {
    for (const owner of [false, true]) {
      serve({ ...ADMIN, isOwner: owner }, { [url]: rows, "/api/me/permissions": { admin: true, jobs: [], actions: ["balances.view", "adjustments.approve", "cashouts.view", "cashouts.approve", "cashouts.mark_paid", "payouts.view", "payouts.approve", "payouts.mark_paid"] } });
      const { unmount } = show(page);
      await screen.findAllByRole("button", { name: "رد" });
      await waitFor(() => expect(screen.queryAllByRole("button", { name: /^(تأیید|ثبت واریز)$/ })).toHaveLength(owner ? buttons : 0));
      unmount();
    }
  });
});
