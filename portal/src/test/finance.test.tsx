import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const ME = { id: "me1", email: "f@example.test", name: "مالی", role: "admin", isSenior: false, twoFactorEnabled: true };
type H = (method: string, body: unknown) => [number, unknown];
let calls: { url: string; method: string; body?: unknown }[] = [];
function serve(perms: { roles: string[]; actions: string[] }, routes: Record<string, H> = {}) {
  calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: u, method, body });
    const json = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s });
    if (u.endsWith("/api/me")) return json(ME);
    if (u.endsWith("/api/me/permissions")) return json(perms);
    if (u.endsWith("/api/presence/me")) return json({ available: false, onLeaveUntil: null });
    for (const [k, f] of Object.entries(routes)) if (u.startsWith(k)) { const [s, v] = f(method, body); return json(v, s); }
    return json([]);
  }) as unknown as typeof fetch;
}
const show = (p: string) => render(<SessionProvider><MemoryRouter initialEntries={[p]}><App /></MemoryRouter></SessionProvider>);
const BILLING = { roles: ["billing"], actions: ["payments.view", "balances.view", "adjustments.prepare", "cashouts.view", "cashouts.prepare", "cashouts.mark_paid"] };
const FINANCE = { roles: ["finance_manager"], actions: ["payments.view", "balances.view", "adjustments.approve", "cashouts.view", "cashouts.approve"] };
const SHEBA = "IR820540102680020817909002";
const CASHOUTS = [{ id: "co1", credits: 100, amountToman: 630000, sheba: SHEBA, holderName: "علی رضایی", status: "approved", preparedBy: "b1", approvedBy: "f1",
  customerName: "علی", customerPhone: "0912***4567", createdAt: "2026-12-16T08:00:00Z" }];
const ADJ = [{ id: "a1", userId: "u1", kind: "goodwill", credits: 10, reason: "جبران", status: "prepared", preparedBy: "me1", createdAt: "2026-12-16T08:00:00Z" },
  { id: "a2", userId: "u1", kind: "refund", credits: 5, reason: "کار انجام نشد", status: "prepared", preparedBy: "b1", createdAt: "2026-12-16T08:00:00Z" }];

describe("finance and billing pages", () => {
  it("billing lands on cash-outs, finance on adjustments", async () => {
    serve(BILLING, { "/api/admin/cashouts": () => [200, CASHOUTS] });
    const a = show("/admin/start");
    expect(await screen.findByRole("heading", { name: "برداشت‌ها" })).toBeTruthy();
    a.unmount();
    serve(FINANCE, { "/api/admin/adjustments": () => [200, ADJ] });
    show("/admin/start");
    expect(await screen.findByRole("heading", { name: "اصلاح‌های اعتبار" })).toBeTruthy();
  });
  it("billing's menu has the money pages, not the request pages", async () => {
    serve(BILLING, { "/api/admin/cashouts": () => [200, CASHOUTS] });
    show("/admin/cashouts");
    await screen.findByRole("heading", { name: "برداشت‌ها" });
    await waitFor(() => expect(document.getElementById("adminMenu")!.textContent).not.toContain("درخواست‌های مشتری"));
    const menu = document.getElementById("adminMenu")!.textContent!;
    for (const l of ["پرداخت‌ها", "اعتبار مشتری‌ها", "اصلاح‌های اعتبار", "برداشت‌ها"]) expect(menu).toContain(l);
  });
  it("a cash-out row shows the full Sheba and Toman; marking paid needs a bank reference", async () => {
    serve(BILLING, { "/api/admin/cashouts/co1/paid": () => [200, { id: "co1", status: "paid" }], "/api/admin/cashouts": () => [200, CASHOUTS] });
    show("/admin/cashouts");
    expect(await screen.findByText(SHEBA)).toBeTruthy();
    expect(screen.getByText(/۶۳۰٬۰۰۰/)).toBeTruthy();
    const paid = screen.getByRole("button", { name: "ثبت واریز" });
    expect(paid).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("شمارهٔ پیگیری بانک"), { target: { value: "12345678" } });
    fireEvent.click(paid);
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/admin/cashouts/co1/paid", body: { bankRef: "12345678" } }));
  });
  it("the approve button is absent on items the viewer prepared", async () => {
    serve(FINANCE, { "/api/admin/adjustments": () => [200, ADJ] });
    show("/admin/adjustments");
    const rows = await screen.findAllByRole("listitem");
    const mine = rows.find((r) => r.textContent!.includes("جبران"))!, other = rows.find((r) => r.textContent!.includes("کار انجام نشد"))!;
    expect(within(mine).queryByRole("button", { name: "تأیید" })).toBeNull();
    expect(within(other).getByRole("button", { name: "تأیید" })).toBeTruthy();
  });
  it("a refusal by rule shows its Persian text", async () => {
    serve(FINANCE, { "/api/admin/adjustments/a2/approve": () => [403, { message: "POLICY_DENIED:over-limit-needs-md", statusCode: 403 }], "/api/admin/adjustments": () => [200, ADJ] });
    show("/admin/adjustments");
    fireEvent.click(await screen.findByRole("button", { name: "تأیید" }));
    expect(await screen.findByText("بالاتر از سقف فقط مدیرعامل می‌تواند تأیید کند.")).toBeTruthy();
  });
  it("adjustment form: a refund picks one of the customer's purchases", async () => {
    serve(BILLING, {
      "/api/admin/credits/u1": () => [200, { id: "u1", name: "علی", phone: "0912***4567", available: 60, cashable: 0, held: 0,
        lots: [{ id: "L1", source: "purchase", credits: 60, remaining: 60, tomanPerCredit: 7000, expiresAt: "2027-12-16T00:00:00Z", createdAt: "2026-12-16T00:00:00Z" }], ledger: [], adjustments: [], cashouts: [] }],
      "/api/admin/adjustments": (m) => (m === "POST" ? [201, { id: "a9" }] : [200, []]),
      "/api/admin/credits": () => [200, [{ id: "u1", name: "علی", phone: "0912***4567", available: 60, cashable: 0, held: 0 }]],
    });
    show("/admin/credits");
    fireEvent.change(await screen.findByLabelText("جست‌وجوی مشتری (نام یا شماره)"), { target: { value: "علی" } });
    fireEvent.click(await screen.findByRole("button", { name: /علی/ }));
    fireEvent.change(await screen.findByLabelText("نوع"), { target: { value: "refund" } });
    fireEvent.change(screen.getByLabelText("خرید مبدأ"), { target: { value: "L1" } });
    fireEvent.change(screen.getByLabelText("تعداد اعتبار"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("دلیل"), { target: { value: "کار انجام نشد" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت برای تأیید" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")?.body).toEqual({ userId: "u1", kind: "refund", credits: 20, reason: "کار انجام نشد", sourceLotId: "L1" }));
  });
  it("no being-prepared card for billing", async () => {
    serve(BILLING);
    show("/admin");
    await screen.findByRole("heading", { name: "نمای کلی" });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText("بخش‌های نقش تو در حال آماده‌سازی است.")).toBeNull();
  });
});
