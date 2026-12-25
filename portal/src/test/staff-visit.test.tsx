import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const TICK = "هزینهٔ آمدن را به مشتری گفتم و قبول کرد.";
const TECH = { id: "t1", email: "t@example.test", name: "سارا", role: "technician", isSenior: false, twoFactorEnabled: false, username: "sara", displayUsername: "sara", phoneNumber: "09120000001", applicationStatus: "approved" };
const LEAD = { ...TECH, id: "a1", role: "admin", twoFactorEnabled: true, applicationStatus: null };
const DETAIL = { id: "r1", code: "PC-1", type: "remote", status: "in_progress", category: "نرم‌افزار", os: null, tool: null, description: "نصب", customerName: "علی", hasPhone: true,
  contactMethod: "phone", preferredDate: null, preferredSlot: null, visitChoice: null, address: null, escalationNote: null, appointmentKind: null, appointmentAt: null, appointmentNote: null,
  publicNote: null, closingNote: null, waitingSince: null, isSample: false, createdAt: "2026-12-17T07:00:00Z", assignee: { id: "t1", name: "سارا" }, events: [], money: { freeCheck: null, quotes: [] } };
const ROW = { ...DETAIL, type: "onsite", status: "assigned", visitChoice: "visit", address: "تهران، ونک" };
let me: object, fee: object, moved: [number, unknown], sent: { url: string; body: Record<string, unknown> }[], asked: number, down: boolean;

beforeEach(() => {
  me = TECH; fee = { credits: 50, missing: 0 }; moved = [200, {}]; sent = []; asked = 0; down = false;
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === "POST") { sent.push({ url: u, body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify(moved[1]), { status: moved[0] }); }
    if (u.endsWith("/visit-fee")) { asked++; if (down) return new Response(JSON.stringify({ message: "BOOM" }), { status: 500 }); }
    const out = u === "/api/me" ? me : u.endsWith("/visit-fee") ? fee : u === "/api/requests/r1" ? DETAIL : u === "/api/admin/onsite" ? [ROW]
      : u === "/api/me/permissions" ? { roles: ["city_lead"], actions: ["onsite.view", "onsite.assign", "onsite.schedule"] } : u === "/api/presence/me" ? { available: false, onLeaveUntil: null } : [];
    return new Response(JSON.stringify(out), { status: 200 });
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const when = (what: string) => {
  fireEvent.change(screen.getByLabelText(new RegExp(`تاریخ ${what}`)), { target: { value: "1405/10/20" } });
  fireEvent.change(screen.getByLabelText(new RegExp(`ساعت ${what}`)), { target: { value: "10:30" } });
};
const home = async () => {
  show("/technician/requests/r1");
  fireEvent.click(await screen.findByRole("button", { name: "نوبت حضوری" }));
  when("نوبت");
  fireEvent.change(screen.getByLabelText("نوع"), { target: { value: "onsite" } });
};
const save = () => screen.getByRole("button", { name: "ثبت نوبت حضوری" });

describe("staff set a home visit: the cost is told and ticked", () => {
  it("office asks nothing; a home visit can't be saved before the tick, and sends the cost that was told", async () => {
    await home();
    expect(await screen.findByText(/اعتبار مشتری کافی است/)).toBeInTheDocument();
    expect(save()).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: TICK }));
    expect(save()).toBeEnabled();
    fireEvent.change(screen.getByLabelText("نوع"), { target: { value: "office" } });
    expect(screen.queryByRole("checkbox", { name: TICK })).toBeNull();
    expect(save()).toBeEnabled();
    fireEvent.change(screen.getByLabelText("نوع"), { target: { value: "onsite" } });
    expect(await screen.findByRole("checkbox", { name: TICK })).not.toBeChecked();
    expect(save()).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: TICK }));
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ to: "appointment_scheduled", appointmentKind: "onsite", visitCostTold: 50 });
  });

  it("too few credits: how many are missing, no tick, and a look again", async () => {
    fee = { credits: 50, missing: 30 };
    await home();
    expect(await screen.findByText("مشتری ۳۰ اعتبار کم دارد؛ اول باید اعتبار بخرد.")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: TICK })).toBeNull();
    expect(save()).toBeDisabled();
    fee = { credits: 50, missing: 0 };
    screen.getByRole("button", { name: "دوباره ببین" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "دوباره ببین" }));
    expect(await screen.findByRole("checkbox", { name: TICK })).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);   // the pressed button went away; the keyboard stays here
  });

  it("no account: only the office; nothing to hold: as before", async () => {
    fee = { credits: 50, noAccount: true };
    await home();
    expect(await screen.findByText("این مشتری حساب ندارد؛ فقط نوبت دفتر می‌شود گذاشت.")).toBeInTheDocument();
    expect(save()).toBeDisabled();
    fee = { credits: 0 };
    fireEvent.change(screen.getByLabelText("نوع"), { target: { value: "office" } });
    fireEvent.change(screen.getByLabelText("نوع"), { target: { value: "onsite" } });
    await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.click(save());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).not.toHaveProperty("visitCostTold");
  });

  it("the server's refusal is said in words and the cost is asked again", async () => {
    moved = [409, { message: "CUSTOMER_SHORT:20", statusCode: 409 }];
    await home();
    fireEvent.click(await screen.findByRole("checkbox", { name: TICK }));
    fee = { credits: 50, missing: 20 };
    fireEvent.click(save());
    await waitFor(() => expect(screen.getAllByText("مشتری ۲۰ اعتبار کم دارد؛ اول باید اعتبار بخرد.")).toHaveLength(2));
    expect(save()).toBeDisabled();
  });

  it("a clash of times keeps the tick; another cost needs a new one", async () => {
    moved = [409, { message: "VISIT_CLASH", statusCode: 409 }];
    await home();
    fireEvent.click(await screen.findByRole("checkbox", { name: TICK }));
    fireEvent.click(save());
    await screen.findByText(/ویزیت دیگری دارد/);
    expect(screen.getByRole("checkbox", { name: TICK })).toBeChecked();
    await waitFor(() => expect(save()).toBeEnabled());
    moved = [409, { message: "COST_NOT_TOLD", statusCode: 409 }]; fee = { credits: 70, missing: 0 };
    fireEvent.click(save());
    expect(await screen.findByText("۷۰ اعتبار")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: TICK })).not.toBeChecked();
    await waitFor(() => expect(save()).toBeDisabled());
  });

  it("nothing to hold and the second look fails: it says so and offers another look", async () => {
    fee = { credits: 0 }; moved = [409, { message: "VISIT_CLASH", statusCode: 409 }];
    await home();
    await waitFor(() => expect(save()).toBeEnabled());
    down = true;
    fireEvent.click(save());
    const again = await screen.findByRole("button", { name: "دوباره ببین" });
    down = false; again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(save()).toBeEnabled());
  });

  it("the city lead sees the balance and needs the tick too", async () => {
    me = LEAD; fee = { credits: 50, missing: 0, available: 80 };
    show("/admin/onsite");
    fireEvent.click(await screen.findByRole("button", { name: "تعیین وقت" }));
    when("ویزیت");
    expect(await screen.findByText(/اعتبار مشتری: ۸۰ اعتبار/)).toBeInTheDocument();
    const ok = screen.getByRole("button", { name: "ثبت" });
    expect(ok).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: TICK }));
    fireEvent.click(screen.getByRole("button", { name: "تعیین وقت" }));   // pressed again while the form is open
    when("ویزیت");
    expect(screen.getByRole("checkbox", { name: TICK })).toBeChecked();
    fireEvent.click(ok);
    await waitFor(() => expect(sent[0]).toMatchObject({ url: "/api/admin/onsite/r1/schedule", body: { visitCostTold: 50 } }));
    expect(asked).toBe(1);
  });
});
