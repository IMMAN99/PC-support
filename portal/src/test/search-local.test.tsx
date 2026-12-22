// Part S task 9: S-4 in-page filters on the customer's requests, technician queue, admin change requests and admin leave (spec §11, §12).
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { CustomerHome } from "../pages/CustomerHome";
import { TechnicianHome } from "../pages/TechnicianHome";
import { AdminChangeRequests } from "../pages/AdminChangeRequests";
import { AdminLeave } from "../pages/AdminLeave";

let urls: string[] = [];
function serve(routes: Record<string, unknown>) {
  urls = [];
  globalThis.fetch = vi.fn(async (url: string) => {
    urls.push(String(url));
    const out = routes[String(url)];
    return new Response(out === undefined ? "{}" : JSON.stringify(out), { status: out === undefined ? 404 : 200 });
  }) as unknown as typeof fetch;
}
const show = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);
const type = (v: string) => fireEvent.change(screen.getByLabelText("جستجو"), { target: { value: v } });
const AT = "2026-10-20T08:00:00Z";

const REQS = [
  { code: "PC-AAA111", type: "remote", status: "new", category: "شبکه، اینترنت و وای‌فای", createdAt: AT },
  { code: "PC-BBB222", type: "onsite", status: "resolved", category: "ارتقای رم", createdAt: AT },
  { code: "PC-CCC333", type: "remote", status: "resolved", category: "ویروس، بدافزار و امنیت", createdAt: AT },
];

describe("customer requests filter", () => {
  beforeEach(() => serve({ "/api/customer/requests": REQS }));
  it("filters by code, topic and status label, shows «x از y», highlights, and makes no request", async () => {
    show(<CustomerHome />);
    await screen.findByText("PC-AAA111");
    const before = urls.length;
    type("bbb");
    expect(screen.queryByText("PC-AAA111")).toBeNull();
    expect(screen.getByText("۱ از ۳")).toBeInTheDocument();
    expect(document.querySelector("mark")).toHaveTextContent("BBB");
    type("ي"); // Arabic yeh: too short, nothing filtered
    expect(screen.getByText("حداقل ۲ حرف بنویس")).toBeInTheDocument();
    expect(screen.getByText("PC-AAA111")).toBeInTheDocument();
    type("اینترنت"); // topic
    expect(screen.getByText("PC-AAA111")).toBeInTheDocument();
    expect(screen.queryByText("PC-CCC333")).toBeNull();
    type("تمام شد"); // status label (customer wording), two words
    expect(document.querySelectorAll("li.req-card")).toHaveLength(2);
    expect(urls.length).toBe(before);
  });
  it("«چیزی پیدا نشد» only when nothing matches, Esc clears, limits show", async () => {
    show(<CustomerHome />);
    await screen.findByText("PC-AAA111");
    expect(screen.queryByText("چیزی پیدا نشد")).toBeNull();
    type("zzzzz");
    expect(screen.getByText("چیزی پیدا نشد")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.keyDown(screen.getByLabelText("جستجو"), { key: "Escape" });
    expect(screen.getByLabelText("جستجو")).toHaveValue("");
    expect(screen.getByText("PC-AAA111")).toBeInTheDocument();
    type("a b c d e f");
    expect(screen.getByText("حداکثر ۵ کلمه")).toBeInTheDocument();
    expect(screen.getByText("PC-CCC333")).toBeInTheDocument();
    type("x".repeat(101));
    expect(screen.getByText("حداکثر ۱۰۰ نویسه")).toBeInTheDocument();
  });
  it("an empty list has no search box", async () => {
    serve({ "/api/customer/requests": [] });
    show(<CustomerHome />);
    await screen.findByText(/هدف ما پاسخ تا ۱۵ دقیقه است/);
    expect(screen.queryByLabelText("جستجو")).toBeNull();
  });
});

const SUM = { id: "r1", code: "PC-QQQ111", type: "remote", category: "شبکه", os: "ویندوز ۱۰ / ۱۱", tool: "anydesk", description: "وای‌فای وصل نمی‌شود",
  createdAt: new Date().toISOString(), isSample: false, escalationNote: null };
describe("technician queue filter", () => {
  it("filters the shown tab by what a card shows; tab counts stay full", async () => {
    serve({ "/api/queue": { isSenior: true, mine: null, appointments: [],
      waiting: [SUM, { ...SUM, id: "r2", code: "PC-QQQ222", category: "ارتقای رم", description: "رم ۸ گیگ", tool: null }],
      escalated: [{ ...SUM, id: "r3", code: "PC-QQQ333", escalationNote: "مشکل سخت" }] },
      "/api/presence/me": { available: false, onLeaveUntil: null } });
    show(<TechnicianHome />);
    await screen.findByText("PC-QQQ111");
    type("گیگ");
    expect(screen.queryByText("PC-QQQ111")).toBeNull();
    expect(screen.getByText("PC-QQQ222")).toBeInTheDocument();
    expect(screen.getByText("۱ از ۲")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "صف (۲)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "ارجاع‌شده‌ها (۱)" })).toBeInTheDocument();
    type("anydesk");
    expect(screen.getByText("PC-QQQ111")).toBeInTheDocument();
    type("zzzzz");
    expect(screen.getByText("چیزی پیدا نشد")).toBeInTheDocument();
    expect(screen.queryByText("درخواستی در صف نیست.")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /ارجاع‌شده‌ها/ }));
    expect(screen.getByText("چیزی پیدا نشد")).toBeInTheDocument();
    type("سخت");
    expect(screen.getByText("PC-QQQ333")).toBeInTheDocument();
  });
  it("an empty queue has no search box", async () => {
    serve({ "/api/queue": { isSenior: false, mine: null, appointments: [], waiting: [], escalated: [] }, "/api/presence/me": { available: false, onLeaveUntil: null } });
    show(<TechnicianHome />);
    await screen.findByText("درخواستی در صف نیست.");
    expect(screen.queryByLabelText("جستجو")).toBeNull();
  });
});

const CR = (o = {}) => ({ id: "c1", subject: "name", note: "n", newName: null, hasFile: false, status: "open", reason: null, createdAt: AT, decidedAt: null,
  user: { id: "u1", name: "سارا کریمی", email: "sara@example.test" }, ...o });
describe("admin change requests filter", () => {
  it("filters by technician name, subject and status label (not by the hidden email)", async () => {
    serve({ "/api/admin/change-requests": [CR(), CR({ id: "c2", subject: "national_id", status: "approved", user: { id: "u2", name: "علی رضایی", email: "ali@example.test" } })] });
    show(<AdminChangeRequests />);
    await screen.findByText("سارا کریمی");
    type("علی");
    expect(screen.queryByText("سارا کریمی")).toBeNull();
    expect(screen.getByText("۱ از ۲")).toBeInTheDocument();
    type("در انتظار");
    expect(screen.getByText("سارا کریمی")).toBeInTheDocument();
    expect(screen.queryByText("علی رضایی")).toBeNull();
    type("ali@example");
    expect(screen.getByText("چیزی پیدا نشد")).toBeInTheDocument();
  });
});

const LV = (o = {}) => ({ id: "l1", startsAt: AT, hours: 4, reason: "سفر کاری", status: "pending", decisionReason: null, endRequestedAt: null, endRequestReason: null,
  endDecision: null, endDecisionReason: null, endedAt: null, technician: { id: "t1", name: "سارا کریمی" }, overlaps: [], ...o });
describe("admin leave filter", () => {
  it("filters by technician name, status label, reason and overlapping technician; highlights the name", async () => {
    serve({ "/api/admin/leave": [LV(), LV({ id: "l2", status: "approved", reason: null, technician: { id: "t2", name: "علی رضایی" },
      overlaps: [{ id: "o", technicianName: "مریم احمدی", startsAt: AT, hours: 2 }] })] });
    show(<AdminLeave />);
    await screen.findByText("سارا کریمی");
    type("سفر");
    expect(screen.queryByText("علی رضایی")).toBeNull();
    expect(screen.getByText("۱ از ۲")).toBeInTheDocument();
    type("تأیید شد");
    expect(screen.queryByText("سارا کریمی")).toBeNull();
    type("مریم");
    expect(screen.getByText(/علی/)).toBeInTheDocument();
    type("رضایی");
    await waitFor(() => expect(document.querySelector("mark")).toHaveTextContent("رضایی"));
    type("zzzzz");
    expect(screen.getByText("چیزی پیدا نشد")).toBeInTheDocument();
  });
});
