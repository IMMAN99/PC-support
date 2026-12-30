import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const TECH = { id: "t1", email: "t@x.example", name: "رضا", role: "technician", isSenior: false, twoFactorEnabled: false, username: "r", displayUsername: "r", phoneNumber: "09120000001", applicationStatus: "approved" };
const LEAD = { ...TECH, id: "a1", role: "admin", twoFactorEnabled: true, applicationStatus: null }, CUSTOMER = { ...TECH, id: "c1", role: "customer", applicationStatus: null };
type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: typeof TECH | typeof LEAD, routes: Record<string, Handler>, calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];
beforeEach(() => {
  calls = []; routes = { "GET /api/office-days": () => [200, { days: [{ day: "2027-01-02", slots: [0, 1] }] }], "GET /api/customer/credit-check": () => [200, { available: 80, freeUrgent: false, paying: false }], "GET /api/price-items": () => [200, []],
    "GET /api/customer/me": () => [200, { name: "سارا", phone: "0912", contactMethod: null, address: "خیابان ۱", devices: [] }] };
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [200, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const sent = (url: string) => calls.filter((c) => c.method === "POST" && c.url === url).map((c) => c.body);
const detail = (over: Record<string, unknown> = {}) => ({ id: "r1", code: "PC-1", type: "onsite", status: "appointment_scheduled", category: "x", os: null, tool: null, description: "x", customerName: "علی", hasPhone: false, contactMethod: null,
  preferredDate: null, preferredSlot: null, visitChoice: "visit", address: "خیابان ۱", neighbourhood: "ونک", escalationNote: null, appointmentKind: "onsite", appointmentAt: "2027-01-02T08:00:00Z", appointmentNote: null, publicNote: null, closingNote: null,
  waitingSince: null, isSample: false, createdAt: "2026-12-28T07:00:00Z", assignee: { id: "t1", name: "رضا" }, events: [], money: { freeCheck: null, quotes: [] }, ...over });

describe("the technician of a home visit", () => {
  beforeEach(() => { me = TECH; routes["GET /api/requests/r1"] = () => [200, detail()]; });
  it("moves it to the office with a time", async () => {
    show("/dashboard/tech/requests/r1");
    fireEvent.click(await screen.findByRole("button", { name: "تغییر به مراجعه به دفتر: PC-1" }));
    const form = within(screen.getByRole("group", { name: "تغییر به مراجعه به دفتر" }));
    expect(form.getByRole("button", { name: "ثبت" })).toBeDisabled();
    fireEvent.change(form.getByLabelText(/تاریخ نوبت دفتر/), { target: { value: "۱۴۰۵/۱۰/۱۲" } });
    fireEvent.change(form.getByLabelText(/ساعت نوبت دفتر/), { target: { value: "۱۱:۰۰" } });
    fireEvent.click(form.getByRole("button", { name: "ثبت" }));
    await waitFor(() => expect(sent("/api/requests/r1/to-office")).toEqual([{ at: "2027-01-02T07:30:00.000Z" }]));
  });
  it("corrects the address, starting from the one there is; a refusal is shown", async () => {
    routes["POST /api/requests/r1/address"] = () => [409, { message: "NOT_HOME_VISIT" }];
    show("/dashboard/tech/requests/r1");
    fireEvent.click(await screen.findByRole("button", { name: "اصلاح نشانی: PC-1" }));
    expect((screen.getByLabelText("نشانی") as HTMLTextAreaElement).value).toBe("خیابان ۱");
    fireEvent.change(screen.getByLabelText("نشانی"), { target: { value: " خیابان درست ۵ " } });
    fireEvent.click(within(screen.getByRole("group", { name: "اصلاح نشانی" })).getByRole("button", { name: "ثبت" }));
    await waitFor(() => expect(sent("/api/requests/r1/address")).toEqual([{ address: "خیابان درست ۵", neighbourhood: "ونک" }]));
    expect(await screen.findByText("نشانی فقط برای ویزیت در خانه و درخواست باز عوض می‌شود.")).toBeTruthy();
  });
  it("can't go: only with a time; before it, back to the queue", async () => {
    const page = show("/dashboard/tech/requests/r1");
    fireEvent.click(await screen.findByRole("button", { name: "نمی‌توانم بروم: PC-1" }));
    await waitFor(() => expect(sent("/api/requests/r1/cannot-go")).toHaveLength(1));
    expect(await screen.findByText(/به مدیر ویزیت‌ها خبر دادیم/)).toBeTruthy();
    page.unmount();
    routes["GET /api/requests/r1"] = () => [200, detail({ status: "in_progress", appointmentAt: null, appointmentKind: null })];
    show("/dashboard/tech/requests/r1");
    expect(await screen.findByRole("button", { name: "آزاد کردن (برگشت به صف)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /نمی‌توانم بروم/ })).toBeNull();
  });
  it("a home visit that lost its office time can go back to the queue; one with a time can't", async () => {
    const page = show("/dashboard/tech/requests/r1");
    await screen.findByRole("button", { name: "نمی‌توانم بروم: PC-1" });
    expect(screen.queryByRole("button", { name: "آزاد کردن (برگشت به صف)" })).toBeNull();
    page.unmount();
    routes["GET /api/requests/r1"] = () => [200, detail({ appointmentAt: null })];
    show("/dashboard/tech/requests/r1");
    expect(await screen.findByRole("button", { name: "آزاد کردن (برگشت به صف)" })).toBeTruthy();
  });
  it("the form takes the focus and its button says it is open", async () => {
    show("/dashboard/tech/requests/r1");
    const b = await screen.findByRole("button", { name: "اصلاح نشانی: PC-1" });
    expect(b).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(b);
    expect(b).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("محله")).toHaveFocus();
  });
  it("an office visit has only the offer, and says when it waits for the customer; an online request has none of it", async () => {
    let offered: string | null = null;
    routes["GET /api/requests/r1"] = () => [200, detail({ visitChoice: "office", appointmentKind: "office", address: null, homeOfferedAt: offered })];
    routes["POST /api/requests/r1/offer-home"] = () => { offered = "2026-12-28T07:00:00Z"; return [200, {}]; };
    const page = show("/dashboard/tech/requests/r1");
    fireEvent.click(await screen.findByRole("button", { name: "پیشنهاد آمدن کارشناس: PC-1" }));
    expect(await screen.findByText(/منتظر جواب مشتری در صفحهٔ درخواستش/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /اصلاح نشانی|تغییر به مراجعه/ })).toBeNull();
    page.unmount();
    routes["GET /api/requests/r1"] = () => [200, detail({ type: "remote", status: "in_progress", visitChoice: null, appointmentKind: null, appointmentAt: null })];
    show("/dashboard/tech/requests/r1");
    await screen.findByRole("button", { name: "نیاز به خدمات حضوری" });
    expect(screen.queryByRole("button", { name: /پیشنهاد آمدن/ })).toBeNull();
  });
});

it("the city lead has the same on the visits page, without «نمی‌توانم بروم»", async () => {
  me = LEAD;
  routes["GET /api/me/permissions"] = () => [200, { admin: false, jobs: [], actions: ["onsite.view", "onsite.assign", "onsite.schedule"] }];
  routes["GET /api/admin/onsite"] = () => [200, [detail(), detail({ id: "r2", code: "PC-2", status: "new", assignee: null, appointmentAt: null, appointmentKind: null })]];
  routes["GET /api/admin/onsite/technicians"] = () => [200, []];
  show("/dashboard/office/onsite");
  expect(await screen.findByRole("button", { name: "تغییر به مراجعه به دفتر: PC-1" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /نمی‌توانم بروم/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "تغییر به مراجعه به دفتر: PC-2" })).toBeNull(); // nobody to set a time for yet
  fireEvent.click(screen.getByRole("button", { name: "اصلاح نشانی: PC-2" }));
  fireEvent.change(screen.getByLabelText("محله"), { target: { value: "یوسف‌آباد" } });
  fireEvent.click(within(screen.getByRole("group", { name: "اصلاح نشانی" })).getByRole("button", { name: "ثبت" }));
  await waitFor(() => expect(sent("/api/admin/onsite/r2/address")).toEqual([{ address: "خیابان ۱", neighbourhood: "یوسف‌آباد" }]));
});

it("the city lead takes the technician off a visit without a time, and swaps one that has a time", async () => {
  me = LEAD;
  routes["GET /api/me/permissions"] = () => [200, { admin: false, jobs: [], actions: ["onsite.view", "onsite.assign", "onsite.schedule"] }];
  routes["GET /api/admin/onsite"] = () => [200, [detail(), detail({ id: "r2", code: "PC-2", appointmentAt: null })]];
  routes["GET /api/admin/onsite/technicians"] = () => [200, []];
  show("/dashboard/office/onsite");
  await screen.findByText("PC-2");
  const row = (code: string) => within(screen.getByText(code).closest("li")!);
  expect(row("PC-1").getByRole("button", { name: "تعویض کارشناس" })).toBeTruthy();
  expect(row("PC-1").queryByRole("button", { name: "برداشتن کارشناس" })).toBeNull();
  expect(row("PC-2").queryByRole("button", { name: "تعویض کارشناس" })).toBeNull();
  fireEvent.click(row("PC-2").getByRole("button", { name: "برداشتن کارشناس" }));
  await waitFor(() => expect(sent("/api/admin/onsite/r2/unassign")).toHaveLength(1));
});

describe("the customer and the offer to come", () => {
  const R = "/api/customer/requests/PC-1";
  const mine = (over: Record<string, unknown> = {}) => ({ code: "PC-1", type: "onsite", status: "appointment_scheduled", category: "x", description: "x", os: null, tool: null, contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: "office", address: null,
    publicNote: null, appointment: { kind: "office", at: "2027-01-02T08:00:00Z" }, createdAt: "2026-12-28T07:00:00Z", events: [], money: { quotes: [], home: false, confirmHours: 48, disputeHours: 48, creditToman: 7000, welcome: { percent: 0, left: 0 } },
    handover: null, homeOffer: { fee: 50 }, ...over });
  beforeEach(() => { me = CUSTOMER; routes[`GET ${R}`] = () => [200, mine()]; });
  it("agrees with address, day and cost", async () => {
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByRole("heading", { name: "پیشنهاد آمدن کارشناس" })).toBeTruthy();
    expect(screen.queryByText("کجا بررسی شود؟")).toBeNull();
    await screen.findByText("روز پیشنهادی");
    fireEvent.click(screen.getAllByRole("button").find((b) => b.className === "day" && !(b as HTMLButtonElement).disabled)!);
    fireEvent.change(screen.getByLabelText("محله"), { target: { value: "ونک" } });
    fireEvent.click(screen.getByLabelText("با آمدن کارشناس موافقم و هزینهٔ آمدن (۵۰ اعتبار) را قبول دارم."));
    fireEvent.click(screen.getByRole("button", { name: "موافقم؛ کارشناس بیاید" }));
    await waitFor(() => expect(sent(`${R}/home`)).toEqual([{ day: "2027-01-02", slot: 0, agreed: true, address: "خیابان ۱", neighbourhood: "ونک", cost: 50 }]));
  });
  it("stays with the office", async () => {
    show("/dashboard/my/requests/PC-1");
    fireEvent.click(await screen.findByRole("button", { name: "در دفتر می‌مانم" }));
    await waitFor(() => expect(sent(`${R}/stay-office`)).toHaveLength(1));
  });
  it("a home visit without a time yet doesn't speak of the office", async () => {
    routes[`GET ${R}`] = () => [200, mine({ visitChoice: "visit", appointment: null, homeOffer: null })];
    show("/dashboard/my/requests/PC-1");
    expect(await screen.findByText("هنوز زمان آمدن کارشناس قطعی نشده؛ با تو تماس می‌گیریم.")).toBeTruthy();
    expect(screen.queryByText(/به دفتر نیا/)).toBeNull();
  });
});
