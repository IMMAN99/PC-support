import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
const BILLING = { admin: false, jobs: [], actions: ["payments.view", "balances.view", "adjustments.prepare", "cashouts.view", "cashouts.prepare", "cashouts.mark_paid"] };
const FINANCE = { admin: false, jobs: [], actions: ["payments.view", "balances.view", "adjustments.approve", "cashouts.view", "cashouts.approve"] };
const SHEBA = "IR820540102680020817909002";
const CASHOUTS = [{ id: "co1", credits: 100, amountToman: 630000, sheba: SHEBA, holderName: "علی رضایی", status: "approved", preparedBy: "b1", approvedBy: "f1",
  customerName: "علی", customerPhone: "0912***4567", createdAt: "2026-12-16T08:00:00Z" }];
const ADJ = [{ id: "a1", userId: "u1", kind: "goodwill", credits: 10, reason: "جبران", status: "prepared", preparedBy: "me1", createdAt: "2026-12-16T08:00:00Z" },
  { id: "a2", userId: "u1", kind: "refund", credits: 5, reason: "کار انجام نشد", status: "prepared", preparedBy: "b1", createdAt: "2026-12-16T08:00:00Z" }];

describe("finance and billing pages", () => {
  it("billing lands on cash-outs, finance on adjustments", async () => {
    serve(BILLING, { "/api/admin/cashouts": () => [200, CASHOUTS] });
    const a = show("/dashboard/office/start");
    expect(await screen.findByRole("heading", { name: "برداشت‌ها" })).toBeTruthy();
    a.unmount();
    serve(FINANCE, { "/api/admin/adjustments": () => [200, ADJ] });
    show("/dashboard/office/start");
    expect(await screen.findByRole("heading", { name: "اصلاح‌های اعتبار" })).toBeTruthy();
  });
  it("billing's menu has the money pages, not the request pages", async () => {
    serve(BILLING, { "/api/admin/cashouts": () => [200, CASHOUTS] });
    show("/dashboard/office/cashouts");
    await screen.findByRole("heading", { name: "برداشت‌ها" });
    await waitFor(() => expect(document.getElementById("adminMenu")!.textContent).not.toContain("درخواست‌های مشتری"));
    const menu = document.getElementById("adminMenu")!.textContent!;
    for (const l of ["پرداخت‌ها", "اعتبار مشتری‌ها", "اصلاح‌های اعتبار", "برداشت‌ها"]) expect(menu).toContain(l);
  });
  it("a cash-out row shows the full Sheba and Toman; marking paid needs a bank reference", async () => {
    serve(BILLING, { "/api/admin/cashouts/co1/paid": () => [200, { id: "co1", status: "paid" }], "/api/admin/cashouts": () => [200, CASHOUTS] });
    show("/dashboard/office/cashouts");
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
    show("/dashboard/office/adjustments");
    const rows = await screen.findAllByRole("listitem");
    const mine = rows.find((r) => r.textContent!.includes("جبران"))!, other = rows.find((r) => r.textContent!.includes("کار انجام نشد"))!;
    expect(within(mine).queryByRole("button", { name: "تأیید" })).toBeNull();
    expect(within(other).getByRole("button", { name: "تأیید" })).toBeTruthy();
  });
  it("a refusal by rule shows its Persian text", async () => {
    serve(FINANCE, { "/api/admin/adjustments/a2/approve": () => [403, { message: "POLICY_DENIED:over-limit-needs-md", statusCode: 403 }], "/api/admin/adjustments": () => [200, ADJ] });
    show("/dashboard/office/adjustments");
    fireEvent.click(await screen.findByRole("button", { name: "تأیید" }));
    expect(await screen.findByText("بالاتر از سقف فقط مدیر کل می‌تواند تأیید کند.")).toBeTruthy();
  });
  it("adjustment form: a refund picks one of the customer's purchases", async () => {
    serve(BILLING, {
      "/api/admin/credits/u1": () => [200, { id: "u1", name: "علی", phone: "0912***4567", available: 60, cashable: 0, held: 0,
        lots: [{ id: "L1", source: "purchase", credits: 60, remaining: 60, tomanPerCredit: 7000, expiresAt: "2027-12-16T00:00:00Z", createdAt: "2026-12-16T00:00:00Z" }], ledger: [], adjustments: [], cashouts: [] }],
      "/api/admin/adjustments": (m) => (m === "POST" ? [201, { id: "a9" }] : [200, []]),
      "/api/admin/credits/search": () => [200, [{ id: "u1", name: "علی", phone: "0912***4567", available: 60, cashable: 0, held: 0 }]],
    });
    show("/dashboard/office/credits");
    fireEvent.change(await screen.findByLabelText("جست‌وجوی مشتری (نام یا شمارهٔ کامل موبایل)"), { target: { value: "علی" } });
    fireEvent.click(await screen.findByRole("button", { name: /علی/ }));
    fireEvent.change(await screen.findByLabelText("نوع"), { target: { value: "refund" } });
    fireEvent.change(screen.getByLabelText("خرید مبدأ"), { target: { value: "L1" } });
    fireEvent.change(screen.getByLabelText("تعداد اعتبار"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("دلیل"), { target: { value: "کار انجام نشد" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت برای تأیید" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/admin/adjustments" && c.method === "POST")?.body).toEqual({ userId: "u1", kind: "refund", credits: 20, reason: "کار انجام نشد", sourceLotId: "L1" }));
  });
  it("no being-prepared card for billing", async () => {
    serve(BILLING);
    show("/dashboard/office");
    await screen.findByRole("heading", { name: "نمای کلی" });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText("بخش‌های نقش تو در حال آماده‌سازی است.")).toBeNull();
  });

  const FIN2 = { admin: false, jobs: [], actions: [...FINANCE.actions, "prices.edit", "disputes.view", "disputes.decide", "jobs.view", "debts.view", "debts.record"] };
  const BILL2 = { admin: false, jobs: [], actions: [...BILLING.actions, "disputes.view", "jobs.view", "debts.view"] };
  const PRICES = [{ id: "p1", name: "نصب یا راه‌اندازی یک نرم‌افزار", nameEn: null, about: null, aboutEn: null, group: "software", place: "any", credits: 30, sort: 10, active: true }];
  const DISPUTES = [{ id: "d1", status: "open", reason: "مشکل هنوز هست", note: null, createdAt: "2026-12-17T08:00:00Z", decidedAt: null, quoteId: "q1", kind: "job",
    credits: 30, payMethod: "credits", tomanValue: 210000, quoteStatus: "done", requestCode: "PC-1", technicianName: "سارا" }];
  it("finance edits a price", async () => {
    serve(FIN2, { "/api/admin/prices": () => [200, PRICES], "/api/services": () => [200, { creditToman: 7000 }] });
    show("/dashboard/office/prices");
    fireEvent.click(await screen.findByRole("button", { name: "ویرایش نصب یا راه‌اندازی یک نرم‌افزار" }));
    fireEvent.change(screen.getByLabelText(/^اعتبار/), { target: { value: "۳۵" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیره" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "نصب یا راه‌اندازی یک نرم‌افزار", nameEn: "", about: "", aboutEn: "", group: "software", place: "any", credits: 35, sort: 10 }));
  });
  it("billing sees prices read-only", async () => {
    serve(BILL2, { "/api/admin/prices": () => [200, PRICES], "/api/services": () => [200, { creditToman: 7000 }] });
    show("/dashboard/office/prices");
    expect(await screen.findByText("نصب یا راه‌اندازی یک نرم‌افزار")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /ویرایش/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "افزودن خدمت" })).toBeNull();
  });
  it("finance lands on disputes and approves one with a note", async () => {
    serve(FIN2, { "/api/admin/disputes": (m) => m === "GET" ? [200, DISPUTES] : [200, { id: "d1", status: "approved" }] });
    show("/dashboard/office/start");
    expect(await screen.findByRole("heading", { name: "اعتراض‌ها" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "پذیرفتن" }));
    fireEvent.change(screen.getByLabelText("یادداشت تصمیم"), { target: { value: "کار ناقص بود" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت تصمیم" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/admin/disputes/d1/approve")?.body).toEqual({ note: "کار ناقص بود" }));
  });
  it("job records filter by technician", async () => {
    serve(FIN2, { "/api/admin/jobs": () => [200, [{ id: "q1", requestCode: "PC-1", kind: "job", technicianName: "سارا", credits: 30, tomanValue: 210000, offPercent: 0,
      payMethod: "credits", chargedAt: "2026-12-17T08:00:00Z", chargedBy: "customer", refundedAt: null, technicianId: "t1" }]] });
    show("/dashboard/office/jobs");
    expect(await screen.findByText(/۲۱۰٬۰۰۰ تومان/)).toBeTruthy();
    fireEvent.change(await screen.findByLabelText("کارشناس"), { target: { value: "t1" } });
    await waitFor(() => expect(calls.some((c) => c.url === "/api/admin/jobs?technicianId=t1")).toBe(true));
  });

  const PAY = (i: number) => ({ id: `p${i}`, credits: 60, amountToman: 420000, status: "paid", createdAt: "2026-12-16T08:00:00Z", refId: null, customerName: `مشتری ${i}`, customerPhone: null });
  const CO = (i: number) => ({ ...CASHOUTS[0], id: `co${i}`, status: "paid" });
  const DIS = (i: number) => ({ ...DISPUTES[0], id: `d${i}` });
  const OUT = (i: number) => ({ id: `o${i}`, technicianId: "t1", technicianName: "سارا", amountToman: 600000, sheba: SHEBA, shebaHolder: "سارا", status: "paid", preparedBy: null, approvedBy: null, createdAt: "2026-12-19T08:00:00Z" });
  it.each([["/dashboard/office/payments", "/api/admin/payments", PAY], ["/dashboard/office/cashouts", "/api/admin/cashouts", CO], ["/dashboard/office/disputes", "/api/admin/disputes?status=open", DIS], ["/dashboard/office/payouts", "/api/admin/payouts", OUT]] as [string, string, (i: number) => object][])(
    "%s: «بیشتر» loads the rows past the first 200, then goes away", async (page, url, row) => {
      serve({ admin: true, jobs: [], actions: [...FIN2.actions, "payouts.view"] });
      const all = Array.from({ length: 230 }, (_, i) => row(i)), rest = globalThis.fetch;
      globalThis.fetch = vi.fn(async (u: string, init?: RequestInit) => {
        if (!String(u).startsWith(url)) return rest(u, init);
        calls.push({ url: String(u), method: "GET" });
        return new Response(JSON.stringify(all.slice(0, Number(new URL(String(u), "http://x").searchParams.get("take") ?? 200))));
      }) as unknown as typeof fetch;
      show(page);
      fireEvent.click(await screen.findByRole("button", { name: "بیشتر" }));
      await waitFor(() => expect(document.querySelectorAll("li.onsite-row").length).toBe(230));
      expect(calls.at(-1)?.url).toBe(`${url}${url.includes("?") ? "&" : "?"}take=400`);
      expect(screen.queryByRole("button", { name: "بیشتر" })).toBeNull();
    }, 20_000);
});
