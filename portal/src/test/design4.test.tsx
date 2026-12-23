import { puzzleResponse } from "./hcPuzzle";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "../App";
import { faRelative, isoToJalali, jalaliDateTimeToIso, siteUrl } from "../api";
import { SessionProvider } from "../session";

const CUSTOMER = { id: "c1", email: "09120000000@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
const AT = "2026-10-20T08:00:00Z";

type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: object | null;
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];

beforeEach(() => {
  me = CUSTOMER; routes = {}; calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "/api/human-check") return puzzleResponse();
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? (me ? [200, me] : [401, { message: "Unauthorized" }])
      : routes[`${method} ${url}`]?.(body) ?? [404, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname}{l.search}</output>; }
function show(path: string) {
  return render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /><Where /></MemoryRouter></SessionProvider>);
}
const where = () => screen.getByTestId("where").textContent;
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);

function detail(status: string, extra: object = {}, events: object[] = []) {
  return { code: "PC-AAA111", type: "remote", status, category: "شبکه، اینترنت و وای‌فای", description: "وای‌فای وصل نمی‌شود", os: "ویندوز ۱۰ / ۱۱",
    tool: "anydesk", contactMethod: "phone", preferredDate: null, preferredSlot: null, visitChoice: null, address: null,
    publicNote: null, appointment: null, createdAt: AT, events: [{ toStatus: "new", createdAt: AT, byCustomer: false, note: null }, ...events], ...extra };
}

describe("customer home (DES-18, DES-19)", () => {
  it("a new customer sees a welcome with the two choices and the response target", async () => {
    routes["GET /api/customer/requests"] = () => [200, []];
    show("/customer");
    expect(await screen.findByText(/هدف ما پاسخ تا ۱۵ دقیقه است/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /ریموت/ })).toHaveAttribute("href", "/customer/new?type=remote");
    expect(screen.getByRole("link", { name: /حضوری/ })).toHaveAttribute("href", "/customer/new?type=onsite");
    expect(screen.queryByText("موردی نیست.")).toBeNull();
  });

  it("lists requests as cards: topic title, status badge, next step; waiting_customer is highlighted", async () => {
    routes["GET /api/customer/requests"] = () => [200, [
      { code: "PC-AAA111", type: "remote", status: "waiting_customer", category: "شبکه", createdAt: AT },
      { code: "PC-BBB222", type: "onsite", status: "assigned", category: "ارتقای رم", createdAt: AT },
    ]];
    const { container } = show("/customer");
    const link = await screen.findByRole("link", { name: "شبکه" });
    expect(link).toHaveAttribute("href", "/customer/requests/PC-AAA111");
    const cards = [...container.querySelectorAll("li.req-card")];
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveClass("needs-reply");
    expect(cards[1]).not.toHaveClass("needs-reply");
    expect(within(cards[0] as HTMLElement).getByText("منتظر تو هستیم")).toBeInTheDocument();
    expect(within(cards[0] as HTMLElement).getByText(/درخواست را باز کن و یادداشت بگذار/)).toBeInTheDocument();
    expect(within(cards[1] as HTMLElement).getByText(/کارشناس درخواستت را برداشته/)).toBeInTheDocument();
    expect(container.querySelector("table")).toBeNull();
  });
});

describe("new request (DES-18, DES-20)", () => {
  const profile = (name: string) => ({ name, phone: "09120000000", contactMethod: null, address: null, devices: [] });
  it("leaves the name empty when it is only the phone number (temporary account name)", async () => {
    routes["GET /api/customer/me"] = () => [200, profile("09120000000")];
    show("/customer/new");
    expect(await screen.findByLabelText("نام و نام خانوادگی")).toHaveValue("");
  });
  it("keeps a real name", async () => {
    routes["GET /api/customer/me"] = () => [200, profile("سارا")];
    show("/customer/new");
    expect(await screen.findByLabelText("نام و نام خانوادگی")).toHaveValue("سارا");
  });
  it("?type=onsite opens the in-person form", async () => {
    routes["GET /api/customer/me"] = () => [200, profile("سارا")];
    routes["GET /api/office-days"] = () => [200, { days: [{ day: "2026-12-26", slots: [0, 1] }] }];
    show("/customer/new?type=onsite");
    expect(await screen.findByRole("group", { name: "روز پیشنهادی" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "حضوری" })).toBeChecked();
  });
});

describe("relative time (DES-21)", () => {
  const now = Date.parse("2026-10-20T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it("says how long ago, in Persian words", () => {
    expect(faRelative(ago(20_000), now)).toBe("همین حالا");
    expect(faRelative(ago(5 * 60_000), now)).toBe("۵ دقیقه پیش");
    expect(faRelative(ago(3 * 3_600_000), now)).toBe("۳ ساعت پیش");
    expect(faRelative(ago(2 * 86_400_000), now)).toBe("۲ روز پیش");
  });
  it("falls back to the full date after 30 days, and to nothing wrong for a future time", () => {
    expect(faRelative(ago(40 * 86_400_000), now)).toMatch(/۱۴۰۵/);
    expect(faRelative(new Date(now + 60_000).toISOString(), now)).toBe("همین حالا");
  });
});

describe("customer request page (DES-21, DES-23)", () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  it("shows the badge beside the title and a four-step progress strip with the current step marked", async () => {
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail("in_progress")];
    const { container } = show("/customer/requests/PC-AAA111");
    const strip = await screen.findByRole("list", { name: "مراحل درخواست" });
    const steps = within(strip).getAllByRole("listitem");
    expect(steps.map((x) => x.textContent)).toEqual(["ثبت شد", "کارشناس برداشت", "در حال انجام", "تمام شد"]);
    expect(steps[2]).toHaveAttribute("aria-current", "step");
    expect(steps[0]).toHaveClass("done");
    expect(steps[3]).not.toHaveClass("done");
    expect(container.querySelector("h1 + .badge, .title-row .badge")).not.toBeNull();
  });
  it("a cancelled request has no progress strip", async () => {
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail("cancelled")];
    show("/customer/requests/PC-AAA111");
    await screen.findByText("PC-AAA111");
    expect(screen.queryByRole("list", { name: "مراحل درخواست" })).toBeNull();
  });
  it("history lines show how long ago, with the full date as a tooltip", async () => {
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail("in_progress", {}, [{ toStatus: "in_progress", createdAt: ago(3 * 3_600_000), byCustomer: false, note: null }])];
    const { container } = show("/customer/requests/PC-AAA111");
    expect(await screen.findByText("۳ ساعت پیش")).toBeInTheDocument();
    expect(container.querySelector(".timeline time[title]")).not.toBeNull();
  });
  it("the note button explains itself while empty and works once there is text", async () => {
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail("in_progress")];
    show("/customer/requests/PC-AAA111");
    const btn = await screen.findByRole("button", { name: "افزودن یادداشت" });
    expect(btn).toBeDisabled();
    expect(screen.getByText("اول یادداشت را بنویس.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("یادداشت برای کارشناس"), { target: { value: "سلام" } });
    expect(btn).toBeEnabled();
    expect(screen.queryByText("اول یادداشت را بنویس.")).toBeNull();
  });
  it("a long description is clamped with «نمایش بیشتر» and opens fully", async () => {
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail("new", { description: "وای‌فای ".repeat(150) })];
    const { container } = show("/customer/requests/PC-AAA111");
    const more = await screen.findByRole("button", { name: "نمایش بیشتر" });
    expect(container.querySelector(".long-text")).toHaveClass("clamped");
    fireEvent.click(more);
    expect(container.querySelector(".long-text")).not.toHaveClass("clamped");
    expect(screen.getByRole("button", { name: "نمایش کمتر" })).toHaveAttribute("aria-expanded", "true");
  });
  it("a short description has no toggle", async () => {
    routes["GET /api/customer/requests/PC-AAA111"] = () => [200, detail("new")];
    show("/customer/requests/PC-AAA111");
    await screen.findByText("وای‌فای وصل نمی‌شود");
    expect(screen.queryByRole("button", { name: "نمایش بیشتر" })).toBeNull();
  });
});

describe("customer info (DES-22)", () => {
  const prof = () => [200, { name: "سارا", phone: "09120000000", contactMethod: "phone", address: null,
    devices: [{ id: "d1", label: "لپ‌تاپ کار", os: null, tool: "anydesk", remoteId: null }] }] as [number, unknown];
  it("deleting a device asks first; «انصراف» keeps it, confirming deletes it", async () => {
    routes["GET /api/customer/me"] = prof;
    routes["DELETE /api/customer/devices/d1"] = () => [204];
    show("/customer/info");
    fireEvent.click(await screen.findByRole("button", { name: "حذف" }));
    const dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText("این دستگاه حذف شود؟")).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "انصراف" }));
    expect(sent("DELETE", "/api/customer/devices/d1")).toHaveLength(0);
    expect(screen.getByText("لپ‌تاپ کار")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "حذف" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "حذف دستگاه" }));
    await waitFor(() => expect(screen.queryByText("لپ‌تاپ کار")).toBeNull());
    expect(sent("DELETE", "/api/customer/devices/d1")).toHaveLength(1);
  });
  it("account deletion sits in its own danger card", async () => {
    routes["GET /api/customer/me"] = prof;
    const { container } = show("/customer/info");
    const btn = await screen.findByRole("button", { name: "حذف حساب" });
    expect(btn.closest(".card")).toHaveClass("danger-zone");
    expect(container.querySelectorAll(".danger-zone")).toHaveLength(1);
  });
});

describe("entry page (DES-24, DES-25, DES-26)", () => {
  it("customers and staff are two equal tabs on one page; customer is the default for «/»", async () => {
    me = null;
    show("/");
    await waitFor(() => expect(where()).toBe("/customer/signin"));
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["مشتری", "کارشناس و مدیر"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("شمارهٔ موبایل")).toBeInTheDocument();
    fireEvent.click(tabs[1]);
    await waitFor(() => expect(where()).toBe("/signin"));
    expect(screen.getByRole("tab", { name: "کارشناس و مدیر" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("ایمیل یا نام کاربری")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "ثبت‌نام کارشناس" })).toHaveAttribute("href", "/signup");
  });
  it("the entry pages explain the portal beside the form", async () => {
    me = null;
    show("/signup");
    expect(await screen.findByRole("heading", { level: 1, name: /پشتیبان پی‌سی/ })).toBeInTheDocument();
    expect(screen.getByText(/هدف ما پاسخ تا ۱۵ دقیقه است/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "ثبت‌نام کارشناس" })).toBeInTheDocument();
  });
  it("links back to the public site only when the portal runs on portal.<site>", () => {
    expect(siteUrl({ protocol: "https:", hostname: "portal.example.ir", port: "" })).toBe("https://example.ir/");
    expect(siteUrl({ protocol: "http:", hostname: "127.0.0.1", port: "5173" })).toBeNull();
  });

  describe("code step", () => {
    beforeEach(() => { me = null; routes["POST /api/auth/phone-number/send-otp"] = () => [200, { status: true }]; });
    const toCode = async () => {
      show("/customer/signin");
      fireEvent.change(await screen.findByLabelText("شمارهٔ موبایل"), { target: { value: "09123456789" } });
      fireEvent.click(screen.getByRole("button", { name: "فرستادن کد" }));
      await screen.findByRole("group", { name: "کد" });
    };
    it("six boxes, a pasted code fills them, the number is masked", async () => {
      await toCode();
      const boxes = screen.getAllByLabelText(/^رقم [۱-۶] از ۶$/);
      expect(boxes).toHaveLength(6);
      expect(screen.getByText("0912•••6789")).toBeInTheDocument();
      fireEvent.change(boxes[0], { target: { value: "۱۲۳۴۵۶" } });
      expect(boxes.map((b) => (b as HTMLInputElement).value).join("")).toBe("123456");
      routes["POST /api/auth/phone-number/verify"] = () => { me = CUSTOMER; return [200, {}]; };
      routes["GET /api/customer/requests"] = () => [200, []];
      fireEvent.click(screen.getByRole("button", { name: "ورود" }));
      await waitFor(() => expect(where()).toBe("/customer"));
      expect(sent("POST", "/api/auth/phone-number/verify")[0].body).toEqual({ phoneNumber: "09123456789", code: "123456" });
    });
    it("typing one digit moves to the next box; backspace in an empty box goes back", async () => {
      await toCode();
      const boxes = screen.getAllByLabelText(/^رقم [۱-۶] از ۶$/);
      fireEvent.change(boxes[0], { target: { value: "7" } });
      expect(boxes[1]).toHaveFocus();
      fireEvent.keyDown(boxes[1], { key: "Backspace" });
      expect(boxes[0]).toHaveFocus();
    });
    it("resend is locked for 60 seconds with a countdown, then sends again", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        await toCode();
        const resend = screen.getByRole("button", { name: /ارسال دوباره/ });
        expect(resend).toBeDisabled();
        expect(resend).toHaveTextContent("ارسال دوباره (۶۰ ثانیه)");
        await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
        expect(screen.getByRole("button", { name: /ارسال دوباره/ })).toHaveTextContent("(۳۵ ثانیه)");
        await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
        const again = screen.getByRole("button", { name: "ارسال دوباره" });
        expect(again).toBeEnabled();
        fireEvent.click(again);
        await waitFor(() => expect(sent("POST", "/api/auth/phone-number/send-otp")).toHaveLength(2));
        expect(screen.getByRole("button", { name: /ارسال دوباره/ })).toBeDisabled();
      } finally { vi.useRealTimers(); }
    });
  });
});

describe("Jalali date and time everywhere", () => {
  it("converts between ISO dates and typed Jalali dates and times (Tehran +03:30)", () => {
    expect(isoToJalali("2026-11-14")).toBe("1405/08/23");
    expect(isoToJalali("2026-03-21")).toBe("1405/01/01");
    expect(jalaliDateTimeToIso("۱۴۰۵/۰۸/۲۳", "۰۹:۳۰")).toBe("2026-11-14T09:30:00+03:30");
    expect(jalaliDateTimeToIso("1405/08/23", "9:05")).toBe("2026-11-14T09:05:00+03:30");
    for (const [d, t] of [["", "09:30"], ["1405/08/23", ""], ["1405/13/01", "09:30"], ["1405/08/23", "24:00"], ["1405/08/23", "9.30"]]) expect(jalaliDateTimeToIso(d, t)).toBeNull();
  });
});

import { Route, Routes } from "react-router";
import { RequestDetail } from "../components/RequestDetail";
import { AdminReview } from "../pages/AdminReview";
import { AdminAudit } from "../pages/AdminAudit";
describe("no native date or time pickers", () => {
  it("the appointment panel takes a Jalali date and a 24-hour time and sends the right instant", async () => {
    const moves: Record<string, unknown>[] = [];
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/move")) { moves.push(JSON.parse(String(init!.body))); return new Response("{}", { status: 200 }); }
      return new Response(JSON.stringify({ id: "x", code: "PC-AAA111", type: "onsite", status: "in_progress", category: "شبکه", os: null, tool: null, description: "d", customerName: "علی", hasPhone: false,
        contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: null, address: null, escalationNote: null, appointmentKind: null, appointmentAt: null,
        appointmentNote: null, publicNote: null, closingNote: null, waitingSince: null, isSample: false, createdAt: "2026-11-01T08:00:00Z", assignee: null, events: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const { container } = render(<MemoryRouter initialEntries={["/technician/requests/x"]}><Routes><Route path="/technician/requests/:id" element={<RequestDetail role="technician" />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "نوبت حضوری" }));
    expect(container.querySelector("input[type=datetime-local], input[type=date], input[type=time]")).toBeNull();
    const send = screen.getByRole("button", { name: "ثبت نوبت حضوری" });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/تاریخ/), { target: { value: "۱۴۰۵/۰۸/۲۳" } });
    fireEvent.change(screen.getByLabelText(/ساعت/), { target: { value: "14:30" } });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    await waitFor(() => expect(moves).toHaveLength(1));
    expect(moves[0]).toMatchObject({ to: "appointment_scheduled", appointmentAt: "2026-11-14T11:00:00.000Z" });
  });

  it("the interview time on the application review is Jalali too", async () => {
    const puts: Record<string, unknown>[] = [];
    const detailBody = { application: { id: "a1", userId: "u1", status: "under_review", submittedAt: null, decidedAt: null, decisionReason: null, requestedItems: [], requestMessage: null,
      interviewAt: null, interviewOutcome: null, interviewNotes: null, notes: [] },
      user: { id: "u1", name: "کارشناس", email: "t@example.test", emailVerified: true, phoneNumber: null, phoneNumberVerified: false, isSenior: false },
      profile: null, documents: [], declarations: [], missing: [], requestableItems: [] };
    globalThis.fetch = vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === "PUT") { puts.push(JSON.parse(String(init.body))); return new Response("{}", { status: 200 }); }
      return new Response(JSON.stringify(detailBody), { status: 200 });
    }) as unknown as typeof fetch;
    const { container } = render(<MemoryRouter initialEntries={["/admin/applications/a1"]}><Routes><Route path="/admin/applications/:id" element={<AdminReview />} /></Routes></MemoryRouter>);
    fireEvent.change(await screen.findByLabelText("نتیجه"), { target: { value: "passed" } });
    expect(container.querySelector("input[type=datetime-local]")).toBeNull();
    fireEvent.change(screen.getByLabelText(/تاریخ مصاحبه/), { target: { value: "1405/08/20" } });
    fireEvent.change(screen.getByLabelText(/ساعت مصاحبه/), { target: { value: "10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت مصاحبه" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ outcome: "passed", heldAt: "2026-11-11T06:30:00.000Z" });
  });

  it("the audit filters take Jalali dates, keep ISO in the URL and the request, and show a shared link's dates in Jalali", async () => {
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.body) bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ items: [], nextCursor: null, total: 0, mode: "all" }), { status: 200 });
    }) as unknown as typeof fetch;
    const { container } = render(<MemoryRouter initialEntries={["/admin/audit?from=2026-10-01"]}><AdminAudit /></MemoryRouter>);
    expect(container.querySelector("input[type=date]")).toBeNull();
    expect(screen.getByLabelText("از تاریخ")).toHaveValue("1405/07/09");
    fireEvent.change(screen.getByLabelText("تا تاریخ"), { target: { value: "1405/07/28" } });
    await waitFor(() => expect(bodies.at(-1)).toMatchObject({ from: "2026-10-01", to: "2026-10-20" }));
    fireEvent.change(screen.getByLabelText("تا تاریخ"), { target: { value: "1405/13/40" } });
    expect(screen.getByText(/تاریخ را درست وارد کن/)).toBeInTheDocument();
  });
});
