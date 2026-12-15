import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider, type Me } from "../session";
import { errorText } from "../fa";
import { faTime } from "../api";
import { TechnicianHome } from "../pages/TechnicianHome";

const TECH: Me = { id: "t1", email: "tech@test.example", name: "سارا محمدی", role: "technician", isSenior: false, twoFactorEnabled: false,
  username: "sara_m", displayUsername: "Sara_M", phoneNumber: "09120000001", applicationStatus: "approved" };
const ADMIN: Me = { ...TECH, id: "a1", name: "مدیر", role: "admin", twoFactorEnabled: true, applicationStatus: null };
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const PAST = new Date(Date.now() - 3_600_000).toISOString();
const LV = { id: "l0", startsAt: FUTURE, hours: 2, reason: null, status: "pending", decisionReason: null, createdAt: "2026-10-31T08:00:00Z",
  endRequestedAt: null, endRequestReason: null, endDecision: null, endDecisionReason: null, endedAt: null };

type Handler = (body: Record<string, unknown> | undefined) => [number, unknown?];
let me: Me;
let routes: Record<string, Handler>;
let calls: { method: string; url: string; body: Record<string, unknown> | undefined }[];

beforeEach(() => {
  me = TECH; routes = {}; calls = [];
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(url), body });
    const [status, out] = String(url) === "/api/me" ? [200, me] : routes[`${method} ${url}`]?.(body) ?? [404, {}];
    return new Response(out === undefined ? null : JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});

const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const sent = (method: string, url: string) => calls.filter((c) => c.method === method && c.url === url);

/** The list items of the page itself: the Glisse side menu is a list too, and it is there before the data is. */
const pageItems = () => waitFor(() => {
  const items = screen.getAllByRole("listitem").filter((li) => !li.closest(".pv-side"));
  if (!items.length) throw new Error("no page list items yet");
  return items;
});

describe("technician: leave", () => {
  it("sends the Tehran start time and whole hours 1–10", async () => {
    routes["GET /api/technician/leave"] = () => [200, []];
    routes["POST /api/technician/leave"] = () => [201, LV];
    show("/technician/leave");
    const hours = await screen.findByLabelText("مدت");
    expect([...(hours as HTMLSelectElement).options].map((o) => o.value)).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    fireEvent.change(screen.getByLabelText("تاریخ"), { target: { value: "۱۴۰۵/۰۸/۲۳" } });
    fireEvent.change(screen.getByLabelText("ساعت شروع"), { target: { value: "09:30" } });
    fireEvent.change(hours, { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("دلیل (اختیاری)"), { target: { value: " کار شخصی " } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست مرخصی" }));
    expect(await screen.findByText("درخواستت ثبت شد؛ منتظر تأیید مدیر باش.")).toBeInTheDocument();
    expect(sent("POST", "/api/technician/leave")[0].body).toEqual({ startsAt: "2026-11-14T09:30:00+03:30", hours: 3, reason: "کار شخصی" });
    await waitFor(() => expect(sent("GET", "/api/technician/leave").length).toBeGreaterThan(1)); // list reloaded
  });

  it("omits an empty reason and shows the server's Persian error", async () => {
    routes["GET /api/technician/leave"] = () => [200, []];
    routes["POST /api/technician/leave"] = () => [400, { message: "LEAVE_IN_PAST" }];
    show("/technician/leave");
    fireEvent.change(await screen.findByLabelText("تاریخ"), { target: { value: "1398/10/15" } });
    fireEvent.change(screen.getByLabelText("ساعت شروع"), { target: { value: "09:30" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست مرخصی" }));
    expect(await screen.findByText("زمان شروع گذشته است.")).toBeInTheDocument();
    expect(sent("POST", "/api/technician/leave")[0].body).toEqual({ startsAt: "2020-01-05T09:30:00+03:30", hours: 1 });
  });

  it("lists requests with their status; «لغو» only for pending or approved-not-started", async () => {
    routes["GET /api/technician/leave"] = () => [200, [
      { ...LV, id: "l1", status: "pending" },
      { ...LV, id: "l2", status: "approved" },
      { ...LV, id: "l3", status: "approved", startsAt: PAST },
      { ...LV, id: "l4", status: "rejected", decisionReason: "نیروی کافی نداریم" },
      { ...LV, id: "l5", status: "cancelled" },
    ]];
    routes["POST /api/technician/leave/l1/cancel"] = () => [204];
    show("/technician/leave");
    const items = await pageItems();
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent("در انتظار تأیید");
    expect(items[1]).toHaveTextContent("تأیید شد");
    expect(items[3]).toHaveTextContent("رد شد");
    expect(items[3]).toHaveTextContent("نیروی کافی نداریم");
    expect(items[4]).toHaveTextContent("لغو شد");
    const cancels = screen.getAllByRole("button", { name: "لغو" });
    expect(cancels).toHaveLength(2);
    expect(within(items[0]).getByRole("button", { name: "لغو" })).toBeInTheDocument();
    expect(within(items[1]).getByRole("button", { name: "لغو" })).toBeInTheDocument();
    expect(within(items[2]).queryByRole("button", { name: "لغو" })).toBeNull();
    fireEvent.click(cancels[0]);
    await waitFor(() => expect(sent("POST", "/api/technician/leave/l1/cancel")).toHaveLength(1));
    await waitFor(() => expect(sent("GET", "/api/technician/leave").length).toBeGreaterThan(1));
  });

  it("every error code the leave routes can answer has its own Persian text", () => {
    for (const code of ["LEAVE_HOURS", "LEAVE_IN_PAST", "INVALID_DATE", "REASON_TOO_LONG", "REASON_REQUIRED", "LEAVE_NOT_FOUND", "NOT_PENDING", "ON_LEAVE", "LEAVE_ENDED", "NOT_CANCELLABLE", "INVALID_TEXT", "NOT_ENDABLE", "END_REQUEST_OPEN", "NO_END_REQUEST"]) {
      expect(errorText(code), code).not.toBe(errorText("NO_SUCH_CODE"));
    }
    expect(errorText("LEAVE_HOURS")).toBe("مرخصی باید بین ۱ تا ۱۰ ساعت کامل باشد.");
    expect(errorText("ON_LEAVE")).toBe("الان در مرخصی هستی؛ بعد از پایانش می‌توانی در دسترس شوی.");
  });

  it("a cancel that lost the race says the leave can't be cancelled (not the customer wording)", async () => {
    routes["GET /api/technician/leave"] = () => [200, [{ ...LV, id: "l1", status: "approved" }]];
    routes["POST /api/technician/leave/l1/cancel"] = () => [409, { message: "NOT_CANCELLABLE" }];
    show("/technician/leave");
    fireEvent.click(await screen.findByRole("button", { name: "لغو" }));
    expect(await screen.findByText("این مرخصی دیگر لغو نمی‌شود.")).toBeInTheDocument();
  });
});

describe("technician: request to end a leave early", () => {
  const RUNNING = { ...LV, status: "approved", startsAt: PAST, hours: 3 }; // started an hour ago, ends in two
  const END = "درخواست پایان مرخصی";

  it("the button is only on an approved leave that is in progress without an open request", async () => {
    routes["GET /api/technician/leave"] = () => [200, [
      { ...RUNNING, id: "a" },
      { ...LV, id: "b", status: "approved" },
      { ...LV, id: "c", status: "pending", startsAt: PAST },
      { ...RUNNING, id: "d", startsAt: new Date(Date.now() - 9 * 3_600_000).toISOString(), hours: 2 },
      { ...RUNNING, id: "e", endedAt: PAST, endDecision: "approved", endRequestedAt: PAST },
      { ...RUNNING, id: "f", endRequestedAt: PAST },
    ]];
    show("/technician/leave");
    const items = await pageItems();
    expect(screen.getAllByRole("button", { name: END })).toHaveLength(1);
    expect(within(items[0]).getByRole("button", { name: END })).toBeInTheDocument();
    expect(items[4]).toHaveTextContent("پایان زودتر تأیید شد");
    expect(items[5]).toHaveTextContent("درخواست پایان مرخصی: در انتظار تأیید");
  });

  it("opens an optional reason field, sends it and reloads", async () => {
    routes["GET /api/technician/leave"] = () => [200, [RUNNING]];
    routes["POST /api/technician/leave/l0/end-request"] = () => [204];
    show("/technician/leave");
    fireEvent.click(await screen.findByRole("button", { name: END }));
    fireEvent.change(screen.getByLabelText("دلیل پایان (اختیاری)"), { target: { value: " کارم زود تمام شد " } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال" }));
    await waitFor(() => expect(sent("POST", "/api/technician/leave/l0/end-request")).toHaveLength(1));
    expect(sent("POST", "/api/technician/leave/l0/end-request")[0].body).toEqual({ reason: "کارم زود تمام شد" });
    await waitFor(() => expect(sent("GET", "/api/technician/leave").length).toBeGreaterThan(1));
  });

  it("sends no reason when left empty", async () => {
    routes["GET /api/technician/leave"] = () => [200, [RUNNING]];
    routes["POST /api/technician/leave/l0/end-request"] = () => [204];
    show("/technician/leave");
    fireEvent.click(await screen.findByRole("button", { name: END }));
    fireEvent.click(screen.getByRole("button", { name: "ارسال" }));
    await waitFor(() => expect(sent("POST", "/api/technician/leave/l0/end-request")).toHaveLength(1));
    expect(sent("POST", "/api/technician/leave/l0/end-request")[0].body).toEqual({});
  });

  it("shows the new end time after approval and the reason after a rejection (which may be asked again)", async () => {
    const endedAt = new Date(Date.now() - 600_000).toISOString();
    routes["GET /api/technician/leave"] = () => [200, [
      { ...RUNNING, id: "a", endedAt, endDecision: "approved", endRequestedAt: PAST },
      { ...RUNNING, id: "b", endDecision: "rejected", endRequestedAt: PAST, endDecisionReason: "کسی جایگزین نیست" },
    ]];
    show("/technician/leave");
    const items = await pageItems();
    expect(items[0]).toHaveTextContent("پایان زودتر تأیید شد");
    expect(items[0]).toHaveTextContent(faTime(endedAt));
    expect(within(items[0]).queryByRole("button", { name: END })).toBeNull();
    expect(items[1]).toHaveTextContent("درخواست پایان رد شد");
    expect(items[1]).toHaveTextContent("کسی جایگزین نیست");
    expect(within(items[1]).getByRole("button", { name: END })).toBeInTheDocument();
  });

  it("an unanswered end request of a leave that is over shows nothing about the request", async () => {
    routes["GET /api/technician/leave"] = () => [200, [{ ...RUNNING, startsAt: new Date(Date.now() - 9 * 3_600_000).toISOString(), hours: 2, endRequestedAt: PAST }]];
    show("/technician/leave");
    const [item] = await pageItems();
    expect(item).toHaveTextContent("تأیید شد");
    expect(item).not.toHaveTextContent("در انتظار تأیید مدیر");
    expect(item).not.toHaveTextContent("درخواست پایان");
  });

  it("a lost race shows the Persian text of the error, not the generic fallback", async () => {
    routes["GET /api/technician/leave"] = () => [200, [RUNNING]];
    routes["POST /api/technician/leave/l0/end-request"] = () => [409, { message: "END_REQUEST_OPEN" }];
    show("/technician/leave");
    fireEvent.click(await screen.findByRole("button", { name: END }));
    fireEvent.click(screen.getByRole("button", { name: "ارسال" }));
    expect(await screen.findByText(errorText("END_REQUEST_OPEN"))).toBeInTheDocument();
  });
});

describe("technician: availability during leave", () => {
  const until = "2026-11-02T10:30:00Z"; // 14:00 in Tehran
  beforeEach(() => { routes["GET /api/queue"] = () => [200, { isSenior: false, waiting: [], escalated: [], mine: null, appointments: [] }]; });
  it("shows when the leave ends and disables the switch", async () => {
    routes["GET /api/presence/me"] = () => [200, { available: false, onLeaveUntil: until }];
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    const sw = await screen.findByRole("switch", { name: "در دسترس هستم" });
    expect(sw).toBeDisabled();
    expect(await screen.findByText(/تا ۱۴:۰۰ در مرخصی هستی/)).toBeInTheDocument();
    fireEvent.click(sw);
    expect(sent("POST", "/api/presence/heartbeat")).toHaveLength(0);
  });

  it("a heartbeat answered ON_LEAVE turns the switch off and shows the leave", async () => {
    let leave: string | null = null;
    routes["GET /api/presence/me"] = () => [200, { available: false, onLeaveUntil: leave }];
    routes["POST /api/presence/heartbeat"] = () => { leave = until; return [409, { message: "ON_LEAVE" }]; };
    render(<MemoryRouter><TechnicianHome /></MemoryRouter>);
    const sw = await screen.findByRole("switch", { name: "در دسترس هستم" });
    expect(sw).toBeEnabled();
    fireEvent.click(sw);
    expect(await screen.findByText(/تا ۱۴:۰۰ در مرخصی هستی/)).toBeInTheDocument();
    expect(sw).toBeDisabled();
    expect(sw).toHaveAttribute("aria-checked", "false");
  });
});

describe("admin: leave", () => {
  const ROW = { ...LV, id: "r1", technician: { id: "t1", name: "سارا محمدی" }, overlaps: [] };
  beforeEach(() => { me = ADMIN; });

  it("shows waiting requests with overlaps; approve and reject (reason required) reload the list", async () => {
    routes["GET /api/admin/leave"] = () => [200, [
      { ...ROW, overlaps: [{ id: "o1", technicianName: "رضا احمدی", startsAt: FUTURE, hours: 3 }] },
      { ...ROW, id: "r2", status: "approved" },
      { ...ROW, id: "r3", status: "rejected", decisionReason: "نه" },
    ]];
    routes["POST /api/admin/leave/r1/approve"] = () => [204];
    routes["POST /api/admin/leave/r1/reject"] = () => [204];
    show("/admin/leave");
    const items = await bodyRows();
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("سارا محمدی");
    expect(items[0]).toHaveTextContent("در انتظار تأیید");
    expect(items[0]).toHaveTextContent("رضا احمدی");
    expect(items[0]).toHaveTextContent("هم‌زمان");
    expect(within(items[1]).queryByRole("button", { name: "تأیید" })).toBeNull();

    const reject = within(items[0]).getByRole("button", { name: "رد" });
    expect(reject).toBeDisabled();
    fireEvent.change(within(items[0]).getByLabelText("دلیل رد"), { target: { value: " نیروی کافی نداریم " } });
    expect(reject).toBeEnabled();
    fireEvent.click(reject);
    await waitFor(() => expect(sent("POST", "/api/admin/leave/r1/reject")).toHaveLength(1));
    expect(sent("POST", "/api/admin/leave/r1/reject")[0].body).toEqual({ reason: "نیروی کافی نداریم" });

    fireEvent.click(within(items[0]).getByRole("button", { name: "تأیید" }));
    await waitFor(() => expect(sent("POST", "/api/admin/leave/r1/approve")).toHaveLength(1));
    await waitFor(() => expect(sent("GET", "/api/admin/leave").length).toBeGreaterThan(2));
  });

  it("hides «تأیید» for a pending request whose window is over; «رد» stays", async () => {
    const ended = new Date(Date.now() - 5 * 3_600_000).toISOString();
    routes["GET /api/admin/leave"] = () => [200, [{ ...ROW, id: "r1", startsAt: ended, hours: 2 }, { ...ROW, id: "r2" }]];
    show("/admin/leave");
    const items = await bodyRows();
    expect(within(items[0]).queryByRole("button", { name: "تأیید" })).toBeNull();
    expect(within(items[0]).getByRole("button", { name: "رد" })).toBeInTheDocument();
    expect(within(items[1]).getByRole("button", { name: "تأیید" })).toBeInTheDocument();
  });

  it("a pending end request shows its time and reason with «تأیید پایان» / «رد» (reason required); nothing on other rows", async () => {
    const asked = new Date(Date.now() - 600_000).toISOString();
    const running = { ...ROW, id: "r1", status: "approved", startsAt: PAST, hours: 3, endRequestedAt: asked, endRequestReason: "کارم زود تمام شد" };
    routes["GET /api/admin/leave"] = () => [200, [
      running,
      { ...ROW, id: "r2", status: "approved", startsAt: PAST, hours: 3 },
      { ...running, id: "r3", endDecision: "rejected", endDecisionReason: "نه" },
      { ...running, id: "r4", startsAt: new Date(Date.now() - 9 * 3_600_000).toISOString(), hours: 2 },
    ]];
    routes["POST /api/admin/leave/r1/end/approve"] = () => [204];
    routes["POST /api/admin/leave/r1/end/reject"] = () => [204];
    show("/admin/leave");
    const items = await bodyRows();
    expect(items[0]).toHaveTextContent("درخواست پایان مرخصی");
    expect(items[0]).toHaveTextContent("کارم زود تمام شد");
    expect(items[0]).toHaveTextContent(faTime(asked));
    expect(within(items[1]).queryByRole("button", { name: "تأیید پایان" })).toBeNull();
    expect(within(items[2]).queryByRole("button", { name: "تأیید پایان" })).toBeNull();
    expect(within(items[2]).queryByRole("button", { name: "رد" })).toBeNull();
    expect(items[2]).toHaveTextContent("درخواست پایان رد شد");
    expect(within(items[3]).queryByRole("button", { name: "تأیید پایان" }), "natural end passed").toBeNull();

    const reject = within(items[0]).getByRole("button", { name: "رد" });
    expect(reject).toBeDisabled();
    fireEvent.change(within(items[0]).getByLabelText("دلیل رد"), { target: { value: " کسی جایگزین نیست " } });
    fireEvent.click(reject);
    await waitFor(() => expect(sent("POST", "/api/admin/leave/r1/end/reject")).toHaveLength(1));
    expect(sent("POST", "/api/admin/leave/r1/end/reject")[0].body).toEqual({ reason: "کسی جایگزین نیست" });
    fireEvent.click(within(items[0]).getByRole("button", { name: "تأیید پایان" }));
    await waitFor(() => expect(sent("POST", "/api/admin/leave/r1/end/approve")).toHaveLength(1));
  });

  it("an unanswered end request of a leave that is over has no buttons and no request text", async () => {
    const over = new Date(Date.now() - 9 * 3_600_000).toISOString();
    routes["GET /api/admin/leave"] = () => [200, [{ ...ROW, status: "approved", startsAt: over, hours: 2, endRequestedAt: PAST, endRequestReason: "قدیمی" }]];
    show("/admin/leave");
    const [item] = await bodyRows();
    expect(item).not.toHaveTextContent("قدیمی");
    expect(item).not.toHaveTextContent("درخواست پایان");
    expect(within(item).queryByRole("button")).toBeNull();
  });

  it("says so when the list is empty", async () => {
    routes["GET /api/admin/leave"] = () => [200, []];
    show("/admin/leave");
    expect(await screen.findByText("درخواستی نیست.")).toBeInTheDocument();
  });
});

/** The admin leave list is a table (V3 phase 3): its body rows are what the card list's items were. */
async function bodyRows() {
  return (await screen.findAllByRole("row")).slice(1);
}
