import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FULL } from "./perms";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider, type Me } from "../session";

const TECH: Me = { id: "t1", email: "tech@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
  username: "sara_m", displayUsername: "Sara_M", phoneNumber: "09120000001", applicationStatus: "approved" };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let routes: Record<string, Handler>;
let me: Me;
const ADMIN: Me = { ...TECH, id: "a1", name: "مدیر", role: "admin", twoFactorEnabled: true, applicationStatus: null };
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];
const LINES = [
  { id: "l2", at: "2026-12-19T08:00:00Z", change: 441000, reason: "job_earning", requestCode: "R-1002", availableAt: "2026-12-21T08:00:00Z", waiting: true },
  { id: "l1", at: "2026-12-18T08:00:00Z", change: -95000, reason: "direct_job_share", requestCode: "R-1001", availableAt: null, waiting: false },
];
const WALLET = { available: 705000, waiting: 441000, owed: 0, debtLimitToman: 2000000, minWithdrawalToman: 500000, lines: LINES, sheba: null, payout: null };
const QUEUE = { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [], debtLimitReached: false };

beforeEach(() => {
  calls = []; me = TECH;
  routes = {
    "GET /api/technician/wallet": () => [200, WALLET],
    "GET /api/queue": () => [200, QUEUE],
    "GET /api/me/presence": () => [200, { online: false }],
  };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [200, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);

describe("technician wallet", () => {
  it("shows the numbers in Persian digits; the menu links to it", async () => {
    show("/dashboard/tech/wallet");
    expect(await screen.findByRole("heading", { name: "کیف پول من" })).toBeTruthy();
    expect(await screen.findByText("۷۰۵٬۰۰۰")).toBeTruthy();
    expect(screen.getByText("۴۴۱٬۰۰۰")).toBeTruthy();
    expect(screen.getByText("قابل برداشت")).toBeTruthy();
    expect(screen.queryByText("بدهی به شرکت")).toBeNull();
    expect(screen.getAllByRole("link", { name: "کیف پول من" }).length).toBeGreaterThan(0);
  });
  it("the objection time and Sheba lock follow the settings", async () => {
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, disputeHours: 72, shebaWaitDays: 10 }];
    show("/dashboard/tech/wallet");
    expect(await screen.findByText("بعد از ۷۲ ساعت فرصت اعتراض مشتری")).toBeTruthy();
    expect(screen.getByText("بعد از تغییر شبا، تا ۱۰ روز نمی‌توانی برداشت کنی.")).toBeTruthy();
  });
  it("lists lines in words; a waiting line shows its date", async () => {
    show("/dashboard/tech/wallet");
    expect(await screen.findByText(/سهم کار/)).toBeTruthy();
    expect(screen.getByText(/سهم شرکت از کار نقدی/)).toBeTruthy();
    expect(screen.getByText(/در انتظار تا/)).toBeTruthy();
  });
  it("an earning line shows the percent it was paid at", async () => {
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, lines: [{ ...LINES[0], percent: 73 }, { ...LINES[1], percent: null }] }];
    show("/dashboard/tech/wallet");
    expect((await screen.findByText(/سهم کار/)).textContent).toContain("سهم کار (۷۳٪)");
    expect(screen.getAllByText(/٪/).length).toBe(1);
  });
  it("owing shows the debt", async () => {
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, available: -95000, owed: 95000 }];
    show("/dashboard/tech/wallet");
    expect(await screen.findByText("بدهی به شرکت")).toBeTruthy();
    expect(screen.getByText("۹۵٬۰۰۰")).toBeTruthy();
  });
  it("saving Sheba posts sheba and holder", async () => {
    routes["PUT /api/technician/wallet/sheba"] = () => [200, { last4: "9002", holder: "سارا محمدی" }];
    show("/dashboard/tech/wallet");
    fireEvent.change(await screen.findByLabelText("شماره شبا"), { target: { value: "ir82 0540 1026 8002 0817 9090 02" } });
    fireEvent.change(screen.getByLabelText("نام صاحب حساب"), { target: { value: "سارا محمدی" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیره" }));
    await waitFor(() => expect(sent("PUT", "/api/technician/wallet/sheba")[0]?.body).toEqual({ sheba: "IR820540102680020817909002", holder: "سارا محمدی" }));
  });
  it("an old sign-in is signed out so the person signs in again", async () => {
    routes["PUT /api/technician/wallet/sheba"] = () => [403, { message: "FRESH_SIGN_IN_REQUIRED", statusCode: 403 }];
    show("/dashboard/tech/wallet");
    fireEvent.change(await screen.findByLabelText("شماره شبا"), { target: { value: "IR820540102680020817909002" } });
    fireEvent.change(screen.getByLabelText("نام صاحب حساب"), { target: { value: "سارا محمدی" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیره" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/auth/sign-out")).toBe(true));
  });
  it("withdrawal posts amountToman; the open request shows with a cancel button", async () => {
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, sheba: { last4: "9002", holder: "سارا محمدی", changedAt: "2026-12-01T08:00:00Z" } }];
    routes["POST /api/technician/wallet/withdrawals"] = () => {
      routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, available: 205000, payout: { id: "p1", amountToman: 500000, status: "requested", createdAt: "2026-12-19T09:00:00Z" } }];
      return [201, { id: "p1", status: "requested", amountToman: 500000 }];
    };
    routes["POST /api/technician/wallet/withdrawals/p1/cancel"] = () => [200, { id: "p1", status: "cancelled" }];
    show("/dashboard/tech/wallet");
    expect(await screen.findByText(/حداقل ۵۰۰٬۰۰۰ تومان/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("مبلغ (تومان)"), { target: { value: "۵۰۰۰۰۰" } });
    fireEvent.click(screen.getByRole("button", { name: "درخواست برداشت" }));
    await waitFor(() => expect(sent("POST", "/api/technician/wallet/withdrawals")[0]?.body).toEqual({ amountToman: 500000 }));
    expect(await screen.findByText(/در انتظار بررسی/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "لغو" }));
    await waitFor(() => expect(sent("POST", "/api/technician/wallet/withdrawals/p1/cancel").length).toBe(1));
  });
  it("SHEBA_TOO_NEW shows its text", async () => {
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, sheba: { last4: "9002", holder: "سارا محمدی", changedAt: "2026-12-18T08:00:00Z" } }];
    routes["POST /api/technician/wallet/withdrawals"] = () => [409, { message: "SHEBA_TOO_NEW" }];
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, shebaWaitDays: 7, sheba: { last4: "9002", holder: "سارا محمدی", changedAt: "2026-12-18T08:00:00Z" } }];
    show("/dashboard/tech/wallet");
    fireEvent.change(await screen.findByLabelText("مبلغ (تومان)"), { target: { value: "500000" } });
    fireEvent.click(screen.getByRole("button", { name: "درخواست برداشت" }));
    expect(await screen.findByText("شبای تازه هنوز برای برداشت قفل است.")).toBeTruthy();
  });
  it("technician home shows the wallet summary link, not the old debt note", async () => {
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, available: -95000, owed: 95000 }];
    show("/dashboard/tech");
    expect(await screen.findByText(/بدهی به شرکت: ۹۵٬۰۰۰ تومان/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "کیف پول" })).toBeTruthy();
    expect(sent("GET", "/api/technician/debt").length).toBe(0);
  });
  it("debt limit note on home", async () => {
    routes["GET /api/queue"] = () => [200, { ...QUEUE, debtLimitReached: true }];
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, available: -2500000, owed: 2500000 }];
    show("/dashboard/tech");
    expect(await screen.findByText("تا بدهی‌ات کمتر از ۲٬۰۰۰٬۰۰۰ تومان نشود کار جدید نمی‌گیری.")).toBeTruthy();
  });
  it("an admin doing technician work reaches their wallet from «کار فنی»", async () => {
    me = ADMIN;
    routes["GET /api/me/permissions"] = () => [200, FULL];
    show("/dashboard/office/work");
    fireEvent.click(await screen.findByRole("link", { name: "کیف پول" }));
    expect(await screen.findByRole("heading", { name: "کیف پول من" })).toBeTruthy();
    expect(await screen.findByText("۷۰۵٬۰۰۰")).toBeTruthy();
  });
  it("an earning that waits for the first technician's debt says so", async () => {
    routes["GET /api/technician/wallet"] = () => [200, { ...WALLET, lines: [{ ...LINES[0], waitingFor: "repayment" }] }];
    show("/dashboard/tech/wallet");
    expect(await screen.findByText(/در انتظار تسویهٔ یک بدهی دیگر با شرکت/)).toBeTruthy();
    expect(screen.queryByText(/در انتظار تا/)).toBeNull();
  });
  it("a technician whose work was stopped still reaches the wallet from the menu and the status page, and nothing else", async () => {
    me = { ...TECH, applicationStatus: "revoked" };
    routes["GET /api/applications/me"] = () => [200, { status: "revoked", decisionReason: "دلیل", requestedItems: [], profile: null, documents: [], declarations: [], missing: [], contact: {} }];
    show("/dashboard/apply");
    const links = await screen.findAllByRole("link", { name: "کیف پول من" });
    expect(links.every((l) => l.getAttribute("href") === "/dashboard/tech/wallet")).toBe(true);
    expect(await screen.findByText(/پولی که تا حالا درآورده‌ای/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "صف درخواست‌ها" })).toBeNull();
  });
});
