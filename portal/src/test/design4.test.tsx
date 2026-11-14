import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "../App";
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
