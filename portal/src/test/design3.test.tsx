import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { faAge, ageTier } from "../api";
import { TechnicianHome } from "../pages/TechnicianHome";

describe("queue age (DES-11)", () => {
  it("writes the age in days, hours or minutes, never raw minutes", () => {
    expect(faAge(0)).toBe("۰ دقیقه");
    expect(faAge(40)).toBe("۴۰ دقیقه");
    expect(faAge(60)).toBe("۱ ساعت");
    expect(faAge(190)).toBe("۳ ساعت و ۱۰ دقیقه");
    expect(faAge(2 * 1440 + 180)).toBe("۲ روز و ۳ ساعت");
    expect(faAge(35823)).toBe("۲۴ روز و ۲۱ ساعت");
  });
  it("has three urgency tiers: under 15 min neutral, up to an hour warn, longer bad", () => {
    expect([14, 15, 59, 60].map(ageTier)).toEqual(["", "warn", "warn", "bad"]);
  });
});

const row = (id: string, minutesAgo: number, extra = {}) => ({ id, code: `PC-${id}`, type: "remote", category: "شبکه", os: null, tool: null, description: "چاپگر کار نمی‌کند",
  createdAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(), isSample: false, escalationNote: null, ...extra });
let QUEUE: Record<string, unknown>;
let queueStatus = 200;
beforeEach(() => {
  queueStatus = 200;
  QUEUE = { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [] };
  globalThis.fetch = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.endsWith("/api/presence/me")) return new Response(JSON.stringify({ available: false, onLeaveUntil: null }), { status: 200 });
    if (u.endsWith("/api/queue")) return new Response(JSON.stringify(QUEUE), { status: queueStatus });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
});
const home = () => render(<MemoryRouter><TechnicianHome /></MemoryRouter>);

describe("queue rows (DES-11, DES-17)", () => {
  it("shows the age as text with its tier, and only the code and topic in the heading", async () => {
    QUEUE.waiting = [row("A1", 5), row("B2", 40), row("C3", 2 * 1440 + 200)];
    home();
    const ages = await screen.findAllByTestId("age");
    expect(ages.map((a) => a.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("۵ دقیقه"), expect.stringContaining("۴۰ دقیقه"), expect.stringContaining("۲ روز و ۳ ساعت")]));
    expect(ages.map((a) => [...a.classList].filter((c) => ["warn", "bad"].includes(c)))).toEqual([[], ["warn"], ["bad"]]);
    expect(ages[2]).toHaveTextContent("خیلی منتظر مانده");   // not colour alone
  });
  it("tells the technician why «برداشتن» is off while a request is active", async () => {
    QUEUE.waiting = [row("A1", 5)];
    QUEUE.mine = { id: "m", code: "PC-MINE", status: "in_progress" };
    home();
    const btn = await screen.findByRole("button", { name: "برداشتن" });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAccessibleDescription("اول درخواست فعالت را تمام کن.");
    expect(screen.getAllByText("اول درخواست فعالت را تمام کن.")).toHaveLength(1);
  });
  it("shows an empty state that says the page refreshes itself", async () => {
    home();
    expect(await screen.findByText("منتظر درخواست جدید؛ صفحه هر ۱۵ ثانیه به‌روز می‌شود.")).toBeInTheDocument();
  });
  it("shows skeleton cards while the first load runs", async () => {
    home();
    expect(screen.getByRole("status", { name: "در حال بارگذاری" })).toHaveAttribute("aria-busy", "true");
    await screen.findByRole("heading", { name: "صف درخواست‌ها" });
  });
  it("puts the load failure in an error card with a retry", async () => {
    queueStatus = 500;
    home();
    const alert = await screen.findByRole("alert");
    expect(alert.closest(".card")).not.toBeNull();
    expect(screen.getByRole("button", { name: "تلاش دوباره" })).toBeInTheDocument();
  });
});

import { Apply } from "../pages/Apply";
const APP = { status: "draft", submittedAt: null, decisionReason: null, requestedItems: [], requestMessage: null, reapplyAfter: null,
  contact: { name: "سارا", email: "a@b.test", emailVerified: true, phoneNumber: "0912", phoneNumberVerified: true },
  profile: { skills: ["network"], tools: ["anydesk"], yearsExperience: 3, workHistory: null, onSite: false, serviceArea: null, preferredHours: null, languages: [], bio: null },
  documents: [], missing: ["doc:national_id", "declaration:code_of_conduct"], requiredDocuments: ["national_id"],
  declarations: [{ key: "code_of_conduct", title: "اصول رفتار", version: "1", acceptedAt: null }] };
function apply(over = {}) {
  globalThis.fetch = vi.fn(async (url: string) => String(url).endsWith("/api/applications/me") ? new Response(JSON.stringify({ ...APP, ...over }), { status: 200 })
    : new Response(JSON.stringify(String(url) === "/api/me" ? { id: "u", role: "customer", name: "سارا", email: "a@b.test", username: "sara", phoneNumber: "0912", emailConfirmed: true, applicationStatus: "draft" } : { text: "متن" }), { status: 200 })) as unknown as typeof fetch;
  return render(<SessionProvider><MemoryRouter><Apply /></MemoryRouter></SessionProvider>);
}

describe("application steps (DES-12, DES-13)", () => {
  it("says which step the applicant is on and lists what is missing above the steps", async () => {
    const { container } = apply();
    expect(await screen.findByText("مرحلهٔ ۲ از ۴")).toBeInTheDocument();
    const missing = screen.getByText("برای ارسال، این موارد هنوز کامل نشده‌اند:");
    const firstStep = container.querySelector("details")!;
    expect(missing.compareDocumentPosition(firstStep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector(".progress")).toHaveTextContent("پذیرش اصول رفتار حرفه‌ای و متن‌ها");
  });
  it("collapses a finished step and keeps the unfinished one open", async () => {
    const { container } = apply();
    await screen.findByText("مرحلهٔ ۲ از ۴");
    const [profile, docs, decl] = [...container.querySelectorAll("details")];
    expect(profile).not.toHaveAttribute("open");
    expect(docs).toHaveAttribute("open");
    expect(decl).toHaveAttribute("open");
  });
  it("marks required fields with a star and a legend", async () => {
    apply({ profile: null, missing: ["profile"] });
    const years = await screen.findByLabelText(/چند سال سابقهٔ کار داری/);
    expect(years).toBeRequired();
    expect(years.closest("label")!.querySelector(".req")).not.toBeNull();
    expect(screen.getByText("ستاره‌دار یعنی لازم است.")).toBeInTheDocument();
  });
  it("gives a reason beside each disabled main button", async () => {
    apply();
    await screen.findByText("مرحلهٔ ۲ از ۴");
    expect(screen.getByRole("button", { name: "بارگذاری" })).toHaveAccessibleDescription("اول فایل را انتخاب کن.");
    expect(await screen.findByRole("button", { name: "ثبت پذیرش" })).toHaveAccessibleDescription("اول همهٔ کادرها را تیک بزن.");
    expect(screen.getByRole("button", { name: "ارسال درخواست" })).toHaveAccessibleDescription("اول موارد ناقص بالای صفحه را کامل کن.");
  });
});

import { Route, Routes } from "react-router";
import { RequestDetail } from "../components/RequestDetail";
const DETAIL = { id: "x", code: "PC-AAA111", type: "remote", status: "in_progress", category: "شبکه", os: null, tool: null, description: "d", customerName: "علی", hasPhone: false,
  contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: null, address: null, escalationNote: null, appointmentKind: null, appointmentAt: null,
  appointmentNote: null, publicNote: null, closingNote: null, waitingSince: null, isSample: false, createdAt: "2026-11-01T08:00:00Z", assignee: null, events: [] };
let moves: Record<string, unknown>[];
function detail(status = "in_progress", type = "remote") {
  moves = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/move")) { moves.push(JSON.parse(String(init!.body))); return new Response("{}", { status: 200 }); }
    return new Response(JSON.stringify({ ...DETAIL, status, type }), { status: 200 });
  }) as unknown as typeof fetch;
  return render(<MemoryRouter initialEntries={["/dashboard/tech/requests/x"]}><Routes><Route path="/dashboard/tech/requests/:id" element={<RequestDetail role="technician" />} /></Routes></MemoryRouter>);
}

describe("request actions (DES-14)", () => {
  it("has no shared note box; escalate opens its own panel and needs a note", async () => {
    detail();
    fireEvent.click(await screen.findByRole("button", { name: "ارجاع به کارشناس ارشد" }));
    expect(screen.queryByLabelText(/یادداشت \(برای ارجاع/)).toBeNull();
    expect(screen.getByRole("heading", { name: "ارجاع: یادداشت لازم است" })).toBeInTheDocument();
    const send = screen.getByRole("button", { name: "ارسال ارجاع" });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription("اول یادداشت را بنویس.");
    const box = screen.getByLabelText(/چرا ارجاع می‌دهی/);
    expect(box).toBeRequired();
    fireEvent.change(box, { target: { value: "نیاز به دسترسی ارشد" } });
    fireEvent.click(send);
    await waitFor(() => expect(moves).toHaveLength(1));
    expect(moves[0]).toMatchObject({ to: "escalated", note: "نیاز به دسترسی ارشد" });
  });
  it("resolve asks for the closing note in its own panel", async () => {
    detail();
    fireEvent.click(await screen.findByRole("button", { name: "تمام شد" }));
    expect(screen.getByRole("heading", { name: "پایان کار: یادداشت لازم است" })).toBeInTheDocument();
    expect(moves).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(/یادداشت پایان/), { target: { value: "رفع شد" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت پایان کار" }));
    await waitFor(() => expect(moves[0]).toMatchObject({ to: "resolved", note: "رفع شد" }));
  });
  it("cancel is a link that opens a panel whose red button is the confirmation", async () => {
    detail();
    const link = await screen.findByRole("button", { name: "لغو" });
    expect(link).toHaveClass("btn-danger-link");
    fireEvent.click(link);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const confirmBtn = screen.getByRole("button", { name: "لغو درخواست" });
    expect(confirmBtn).toHaveClass("btn-danger");
    expect(confirmBtn).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/دلیل لغو/), { target: { value: "مشتری جواب نداد" } });
    fireEvent.click(confirmBtn);
    await waitFor(() => expect(moves[0]).toMatchObject({ to: "cancelled", note: "مشتری جواب نداد" }));
  });
  it("keeps one primary action in the bar, also while waiting for the customer", async () => {
    const { container } = detail("waiting_customer");
    await screen.findByRole("button", { name: "ادامهٔ کار" });
    expect(container.querySelectorAll(".actions-main .btn-primary")).toHaveLength(1);
  });
  it("puts the appointment form in a panel too, not under the bar", async () => {
    detail("in_progress", "onsite"); // an online request is handed over instead (handover.test.tsx)
    await screen.findByRole("button", { name: "تمام شد" });
    expect(screen.queryByRole("heading", { name: "نیاز به بررسی حضوری؟" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "نوبت حضوری" }));
    expect(screen.getByRole("heading", { name: "نوبت حضوری" })).toBeInTheDocument();
    expect(screen.getByLabelText(/تاریخ نوبت/)).toBeRequired();
  });
});

import { jalaliToIso } from "../api";
describe("Jalali leave date (DES-16)", () => {
  it("converts known dates, including the leap Esfand 30", () => {
    expect(jalaliToIso("1405/08/23")).toBe("2026-11-14");
    expect(jalaliToIso("۱۴۰۶/۰۱/۰۱")).toBe("2027-03-21");
    expect(jalaliToIso("1403-12-30")).toBe("2025-03-20");
  });
  it("rejects what is not a real Jalali date", () => {
    for (const t of ["", "1405/13/01", "1405/07/31", "1404/12/30", "1405/8", "hello", "1405/00/10"]) expect(jalaliToIso(t), t).toBeNull();
  });
  it("agrees with the platform calendar for every day of 1400-1450", () => {
    const f = new Intl.DateTimeFormat("en-US-u-ca-persian-nu-latn", { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" });
    for (let t = Date.UTC(2021, 2, 21, 12); t < Date.UTC(2071, 2, 21, 12); t += 86_400_000) {
      const [m, d, y] = f.format(t).replace(" AP", "").split("/");
      expect(jalaliToIso(`${y}/${m}/${d}`)).toBe(new Date(t).toISOString().slice(0, 10));
    }
  });
});

describe("leave form layout (DES-16)", () => {
  it("shows the hours with their unit and puts date, start and hours in one row", async () => {
    globalThis.fetch = vi.fn(async () => new Response("[]", { status: 200 })) as unknown as typeof fetch;
    const { Leave } = await import("../pages/Leave");
    const { container } = render(<Leave />);
    const hours = await screen.findByLabelText("مدت");
    expect([...(hours as HTMLSelectElement).options][0]).toHaveTextContent("۱ ساعت");
    expect(container.querySelector(".grid3")).toContainElement(screen.getByLabelText("تاریخ"));
    expect(container.querySelector(".grid3")).toContainElement(hours);
    expect(screen.getByLabelText("تاریخ")).toHaveAccessibleDescription(new RegExp(`مثلاً ${exampleDate()}`));
  });
});

import { App } from "../App";
import { exampleDate } from "../api";
import { SessionProvider, type Me } from "../session";
describe("account page: one section at a time, one primary (DES-15)", () => {
  const TECH: Me = { id: "t1", email: "tech@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
    username: "sara_m", displayUsername: "Sara_M", phoneNumber: "09120000001", applicationStatus: "approved" };
  function account() {
    globalThis.fetch = vi.fn(async (url: string) => String(url) === "/api/me" ? new Response(JSON.stringify(TECH), { status: 200 })
      : String(url).endsWith("/technician/account") ? new Response(JSON.stringify({ profile: { skills: [], tools: [], onSite: false, serviceArea: null, preferredHours: null }, changeRequests: [] }), { status: 200 })
      : new Response("{}", { status: 404 })) as unknown as typeof fetch;
    return render(<SessionProvider><MemoryRouter initialEntries={["/dashboard/my/info"]}><App /></MemoryRouter></SessionProvider>);
  }
  it("shows values with «ویرایش» and opens one form at a time", async () => {
    account();
    expect(await screen.findByRole("heading", { name: "اطلاعات من" })).toBeInTheDocument();
    expect(screen.queryByLabelText("نام کاربری")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "ویرایش نام کاربری" }));
    expect(screen.getByLabelText("نام کاربری")).toHaveValue("Sara_M");
    fireEvent.click(screen.getByRole("button", { name: "ویرایش ایمیل" }));
    expect(screen.queryByLabelText("نام کاربری")).toBeNull();
    expect(screen.getByLabelText("ایمیل جدید")).toBeInTheDocument();
  });
  it("keeps orange for the work profile save only", async () => {
    const { container } = account();
    await screen.findByRole("button", { name: "ذخیرهٔ پروفایل کاری" });
    fireEvent.click(screen.getByRole("button", { name: "ویرایش رمز عبور" }));
    expect(screen.getByRole("button", { name: "تغییر رمز" })).toHaveClass("btn-ghost");
    expect([...container.querySelectorAll("main .btn-primary")].map((b) => b.textContent)).toEqual(["ذخیرهٔ پروفایل کاری"]);
  });
});
