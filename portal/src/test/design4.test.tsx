import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "../App";
import { faRelative } from "../api";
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
    show("/customer/new?type=onsite");
    expect(await screen.findByLabelText("روز پیشنهادی")).toBeInTheDocument();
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
