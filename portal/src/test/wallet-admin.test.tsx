import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const ME = { id: "me1", email: "f@example.test", name: "مالی", role: "admin", isSenior: false, twoFactorEnabled: true };
type H = (method: string, body: unknown) => [number, unknown];
let calls: { url: string; method: string; body?: unknown }[] = [];
function serve(perms: { admin: boolean; jobs: string[]; actions: string[] }, routes: Record<string, H> = {}) {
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
const SHEBA = "IR820540102680020817909002";
const BILLING = { admin: false, jobs: [], actions: ["cashouts.view", "wallets.view", "payouts.view", "payouts.prepare", "payouts.mark_paid", "jobs.view"] };
const FINANCE = { admin: false, jobs: [], actions: ["wallets.view", "payouts.view", "payouts.approve", "debts.record", "jobs.view"] };
const WALLETS = [{ technicianId: "t2", name: "رضا", available: -300000, waiting: 0, owed: 300000 }, { technicianId: "t1", name: "سارا", available: 705000, waiting: 441000, owed: 0 }];
const P = (status: string, extra: Record<string, unknown> = {}) => ({ id: `p-${status}`, technicianId: "t1", technicianName: "سارا", amountToman: 600000, sheba: SHEBA, shebaHolder: "سارا محمدی",
  status, preparedBy: status === "requested" ? null : "b1", approvedBy: ["approved", "paid"].includes(status) ? "f1" : null, createdAt: "2026-12-19T08:00:00Z", ...extra });

describe("staff wallets and payouts", () => {
  it("finance can clear a last debt under 1,000 Toman, but only the whole of it", async () => {
    serve(FINANCE, { "/api/admin/debts/t2/repayment": () => [201, {}], "/api/admin/wallets": () => [200, [{ ...WALLETS[0], available: -700, owed: 700 }]] });
    show("/dashboard/office/debts");
    fireEvent.click(await screen.findByRole("button", { name: "ثبت بازپرداخت رضا" }));
    fireEvent.change(screen.getByLabelText("کد پیگیری بانک"), { target: { value: "REF-1" } });
    const amount = (v: string) => fireEvent.change(screen.getByLabelText("مبلغ (تومان)"), { target: { value: v } });
    const save = screen.getByRole("button", { name: "ثبت" }) as HTMLButtonElement;
    amount("699"); expect(save.disabled).toBe(true);
    amount("700"); expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(calls.find((c) => c.url === "/api/admin/debts/t2/repayment")?.body).toEqual({ amountToman: 700, bankRef: "REF-1" }));
  });
  it("wallets list shows owed first and opens a technician's lines", async () => {
    serve(FINANCE, {
      "/api/admin/wallets/t1": () => [200, { technicianId: "t1", name: "سارا", available: 705000, waiting: 441000, owed: 0, lines: [{ id: "l1", at: "2026-12-19T08:00:00Z", change: 441000, reason: "job_earning", requestCode: "R-1", availableAt: "2026-12-21T08:00:00Z", waiting: true }] }],
      "/api/admin/wallets": () => [200, WALLETS],
    });
    show("/dashboard/office/debts");
    expect(await screen.findByRole("heading", { name: "کیف پول کارشناس‌ها" })).toBeTruthy();
    const names = (await screen.findAllByText(/^(رضا|سارا)$/)).map((e) => e.textContent);
    expect(names).toEqual(["رضا", "سارا"]);
    expect(screen.getByText(/بدهی ۳۰۰٬۰۰۰/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "ریز حساب سارا" }));
    expect(await screen.findByText(/سهم کار/)).toBeTruthy();
  });
  it("finance records a repayment from the wallets page", async () => {
    serve(FINANCE, { "/api/admin/debts/t2/repayment": () => [201, {}], "/api/admin/wallets": () => [200, WALLETS] });
    show("/dashboard/office/debts");
    fireEvent.click(await screen.findByRole("button", { name: "ثبت بازپرداخت رضا" }));
    fireEvent.change(screen.getByLabelText("مبلغ (تومان)"), { target: { value: "۴۰۰۰۰" } });
    fireEvent.change(screen.getByLabelText("کد پیگیری بانک"), { target: { value: "REF-7788" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/admin/debts/t2/repayment")?.body).toEqual({ amountToman: 40000, bankRef: "REF-7788" }));
  });
  it("billing prepares a requested payout and marks an approved one paid with a bank reference", async () => {
    serve(BILLING, { "/api/admin/payouts/": () => [200, {}], "/api/admin/payouts": () => [200, [P("requested"), P("approved", { id: "p2" })]] });
    show("/dashboard/office/payouts");
    expect(await screen.findByRole("heading", { name: "برداشت کارشناس‌ها" })).toBeTruthy();
    expect((await screen.findAllByText(SHEBA)).length).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "آماده‌سازی" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/admin/payouts/p-requested/prepare")).toBe(true));
    const paid = screen.getByRole("button", { name: "ثبت واریز" });
    expect(paid).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("شمارهٔ پیگیری بانک"), { target: { value: "BANK-1234" } });
    fireEvent.click(paid);
    await waitFor(() => expect(calls.find((c) => c.url === "/api/admin/payouts/p2/paid")?.body).toEqual({ bankRef: "BANK-1234" }));
    expect(screen.getAllByRole("button", { name: "رد" }).length).toBe(1); // billing can't reject an approved payout: only the requested one has «رد»
  });
  it("finance approves; reject asks a reason", async () => {
    serve(FINANCE, { "/api/admin/payouts/": () => [200, {}], "/api/admin/payouts": () => [200, [P("prepared")]] });
    show("/dashboard/office/payouts");
    fireEvent.click(await screen.findByRole("button", { name: "تأیید" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/admin/payouts/p-prepared/approve")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "رد" }));
    fireEvent.change(screen.getByLabelText("دلیل رد"), { target: { value: "شبا اشتباه است" } });
    fireEvent.click(screen.getByRole("button", { name: "رد و برگرداندن به کیف پول" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/admin/payouts/p-prepared/reject")?.body).toEqual({ reason: "شبا اشتباه است" }));
  });
  it("POLICY_DENIED:money-prepare-approve shows its text", async () => {
    serve(FINANCE, { "/api/admin/payouts/p-prepared/approve": () => [403, { message: "POLICY_DENIED:money-prepare-approve" }], "/api/admin/payouts": () => [200, [P("prepared")]] });
    show("/dashboard/office/payouts");
    fireEvent.click(await screen.findByRole("button", { name: "تأیید" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
  it("job records show «سهم کارشناس»", async () => {
    serve(FINANCE, { "/api/admin/jobs": () => [200, [{ id: "q1", requestCode: "PC-1", kind: "job", technicianName: "سارا", credits: 90, tomanValue: 630000, offPercent: 0,
      payMethod: "credits", chargedAt: "2026-12-17T08:00:00Z", chargedBy: "customer", refundedAt: null, technicianId: "t1", earningToman: 441000 }]] });
    show("/dashboard/office/jobs");
    expect(await screen.findByText(/سهم کارشناس ۴۴۱٬۰۰۰ تومان/)).toBeTruthy();
  });
  it("the menu has both wallet links for billing", async () => {
    serve(BILLING, { "/api/admin/payouts": () => [200, []] });
    show("/dashboard/office/payouts");
    await screen.findByRole("heading", { name: "برداشت کارشناس‌ها" });
    await waitFor(() => expect(document.getElementById("adminMenu")!.textContent).toContain("کیف پول کارشناس‌ها"));
    expect(document.getElementById("adminMenu")!.textContent).toContain("برداشت کارشناس‌ها");
  });
  it("whoever releases a withdrawal sees that the technician's work was stopped", async () => {
    serve(FINANCE, { "/api/admin/payouts": () => [200, [P("prepared", { technicianStatus: "revoked" }), P("requested", { technicianStatus: "approved" })]] });
    show("/dashboard/office/payouts");
    expect((await screen.findAllByText("همکاری لغو شده")).length).toBe(1);
  });
  it("whoever approves a gift sees what it can cost the company", async () => {
    serve({ admin: false, jobs: [], actions: ["balances.view", "adjustments.approve"] }, { "/api/admin/adjustments": () => [200, [
      { id: "g", kind: "goodwill", credits: 30, reason: "جبران", status: "prepared", preparedBy: "x", createdAt: "2026-12-19T08:00:00Z", maxCostToman: 163800 },
      { id: "r", kind: "refund", credits: 30, reason: "بازگشت", status: "prepared", preparedBy: "x", createdAt: "2026-12-19T08:00:00Z", maxCostToman: null }]] });
    show("/dashboard/office/adjustments");
    expect((await screen.findAllByText(/هزینه برای شرکت: تا ۱۶۳٬۸۰۰ تومان/)).length).toBe(1);
  });
});
