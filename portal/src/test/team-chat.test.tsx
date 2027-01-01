import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { MemoryRouter, useLocation } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";

const BASE = { email: "o@example.test", isSenior: false, twoFactorEnabled: true, username: "o", displayUsername: "o", phoneNumber: "09120000000" };
const OFFICE = { ...BASE, id: "o1", name: "مدیر", role: "admin", applicationStatus: null };
const TECH = { ...BASE, id: "t1", name: "سارا", role: "technician", applicationStatus: "approved" };
type M = { id: number; mine: boolean; body: string; createdAt: string; seen?: boolean; author?: string | null; request: object | null };
const msg = (id: number, mine: boolean, body: string, o: Partial<M> = {}): M => ({ id, mine, body, createdAt: "2026-12-30T08:00:00Z", ...(mine ? { seen: false } : {}), request: null, ...o });
let me: object, thread: { name?: string; canWrite: boolean; more: boolean; messages: M[] }, routes: Record<string, (b?: any) => [number, unknown]>, calls: { at: string; body: any }[];
const called = (at: string) => calls.filter((c) => c.at === at);
const OWN = "/api/technician/messages", THEIRS = "/api/admin/team/t1/messages";
beforeEach(() => {
  me = TECH; calls = []; thread = { name: "سارا محمدی", canWrite: true, more: false, messages: [] };
  routes = { "GET /api/me": () => [200, me], "GET /api/me/permissions": () => [200, { admin: false, jobs: [], actions: ["team.contact"] }], "GET /api/messages": () => [200, { unread: 0, items: [] }],
    [`GET ${OWN}`]: () => [200, thread], [`GET ${THEIRS}`]: () => [200, thread], "GET /api/admin/team/t1/requests": () => [200, [{ id: "q1", code: "PC-BBBBBB", type: "remote" }]] };
  globalThis.fetch = vi.fn(async (u: string, init?: RequestInit) => {
    const at = `${init?.method ?? "GET"} ${u}`, body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ at, body });
    const [status, out] = routes[at]?.(body) ?? [200, []];
    return new Response(JSON.stringify(out), { status });
  }) as unknown as typeof fetch;
});
afterEach(() => { vi.useRealTimers(); });
const Where = () => <p data-testid="at">{useLocation().pathname}</p>;
const show = (path = "/dashboard/tech/messages") => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /><Where /></MemoryRouter></SessionProvider>);
const box = () => screen.findByLabelText("پیام");
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("the chat page", () => {
  it("shows text as text, who wrote it for the office, and «دیده شد»", async () => {
    me = OFFICE;
    thread.messages = [msg(1, true, "<b>سلام</b>", { seen: true, author: "همکار یک" }), msg(2, false, "در راهم", { author: "سارا محمدی" }), msg(3, true, "ممنون", { author: null })];
    const { container } = show("/dashboard/office/team/t1");
    expect(await screen.findByRole("heading", { level: 1, name: "گفت‌وگو با سارا محمدی" })).toBeInTheDocument();
    const items = within(screen.getByRole("region", { name: "پیام‌های گفت‌وگو" })).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("<b>سلام</b>"); expect(container.querySelector("li b")).toBeNull();
    expect(items[0]).toHaveTextContent("همکار یک"); expect(items[0]).toHaveTextContent("دیده شد"); expect(items[2]).not.toHaveTextContent("دیده شد");
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });
  it("sends once on a double press, keeps the keyboard in the box, and empties it", async () => {
    routes[`POST ${OWN}`] = (b) => { thread = { ...thread, messages: [msg(9, true, b.body)] }; return [201, { id: 9 }]; };
    show();
    const b = await box(), button = screen.getByRole("button", { name: "فرستادن" });
    fireEvent.change(b, { target: { value: "سلام دفتر" } });
    button.focus(); fireEvent.click(button); fireEvent.submit(button.closest("form")!);
    expect(await screen.findByText("سلام دفتر", { selector: "li *" })).toBeInTheDocument();
    expect(called(`POST ${OWN}`)).toHaveLength(1);
    expect(b).toHaveValue(""); expect(b).toHaveFocus();
  });
  it("a failed send keeps the text and repeats the same key; a changed text gets a new one", async () => {
    routes[`POST ${OWN}`] = () => [500, {}];
    show();
    const b = await box(), press = async (n: number) => { fireEvent.click(screen.getByRole("button", { name: "فرستادن" })); await waitFor(() => expect(called(`POST ${OWN}`)).toHaveLength(n)); await screen.findByRole("alert"); await waitFor(() => expect(screen.getByRole("button", { name: "فرستادن" })).toBeEnabled()); };
    fireEvent.change(b, { target: { value: "الف" } }); await press(1); await press(2);
    expect(b).toHaveValue("الف");
    fireEvent.change(b, { target: { value: "ب" } }); await press(3);
    const keys = called(`POST ${OWN}`).map((c) => c.body.key);
    expect(keys[0]).toBe(keys[1]); expect(keys[2]).not.toBe(keys[0]);
  });
  it("asks every 5 seconds while seen; a new message is announced and the keyboard stays", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    thread.messages = [msg(1, false, "قدیمی")];
    show(); const b = await box(); b.focus(); fireEvent.change(b, { target: { value: "نیمه" } });
    await screen.findByText("قدیمی");
    expect(screen.getByTestId("chat-news")).toBeEmptyDOMElement();
    const n = called(`GET ${OWN}`).length;
    thread = { ...thread, messages: [...thread.messages, msg(2, false, "تازه رسید")] };
    await tick(5_000);
    expect(called(`GET ${OWN}`).length).toBe(n + 1);
    expect(screen.getByTestId("chat-news")).toHaveTextContent("پیام تازه: تازه رسید");
    expect(screen.getByTestId("chat-news")).toHaveAttribute("aria-live", "polite");
    expect(b).toHaveFocus(); expect(b).toHaveValue("نیمه");
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await tick(10_000); expect(called(`GET ${OWN}`).length).toBe(n + 1);
    hidden.mockRestore();
  });
  it("loads older messages above, without announcing them", async () => {
    thread = { ...thread, more: true, messages: [msg(31, false, "سی‌ویک")] };
    routes[`GET ${OWN}?before=31`] = () => [200, { canWrite: true, more: false, messages: [msg(30, false, "سی")] }];
    show();
    fireEvent.click(await screen.findByRole("button", { name: "پیام‌های قدیمی‌تر" }));
    await screen.findByText("سی");
    expect(screen.getAllByRole("listitem").map((l) => l.querySelector("p")?.textContent)).toEqual(["سی", "سی‌ویک"]);
    expect(screen.queryByRole("button", { name: "پیام‌های قدیمی‌تر" })).toBeNull();
    expect(screen.getByTestId("chat-news")).toBeEmptyDOMElement();
  });
  it("the technician takes a request from the message; one that is gone has no code", async () => {
    thread.messages = [msg(1, false, "بردار", { request: { id: "r1", code: "PC-AAAAAA", type: "remote", mine: false, take: true } }), msg(2, false, "قبلی", { request: { gone: true } })];
    routes["POST /api/queue/r1/claim"] = () => [200, { id: "r1", status: "assigned" }];
    show();
    expect(await screen.findByText("این درخواست در صف تو نیست.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^برداشتن/ }));
    await waitFor(() => expect(screen.getByTestId("at")).toHaveTextContent("/dashboard/tech/requests/r1"));
  });
  it("the office puts a waiting request on a message", async () => {
    me = OFFICE; routes[`POST ${THEIRS}`] = () => [201, { id: 1 }];
    show("/dashboard/office/team/t1");
    fireEvent.change(await screen.findByLabelText("همراه با درخواست (اختیاری)"), { target: { value: "q1" } });
    fireEvent.change(await box(), { target: { value: "این را ببین" } });
    fireEvent.click(screen.getByRole("button", { name: "فرستادن" }));
    await waitFor(() => expect(called(`POST ${THEIRS}`)[0]?.body).toMatchObject({ body: "این را ببین", requestId: "q1" }));
  });
  it("a stopped technician's thread can only be read", async () => {
    me = OFFICE; thread = { ...thread, canWrite: false, messages: [msg(1, false, "قدیمی")] };
    show("/dashboard/office/team/t1");
    expect(await screen.findByText("قدیمی")).toBeInTheDocument();
    expect(screen.queryByLabelText("پیام")).toBeNull();
    expect(screen.getByText("همکاری این کارشناس متوقف شده؛ فقط می‌توانی پیام‌های قبلی را بخوانی.")).toBeInTheDocument();
  });
  it("an owner inside the account: no menu entry, nothing asked", async () => {
    me = { ...TECH, inside: { until: new Date(Date.now() + 600_000).toISOString() } };
    show();
    expect(await screen.findByText("این گفت‌وگو از داخل حساب دیگری بسته است.")).toBeInTheDocument();
    expect(called(`GET ${OWN}`)).toHaveLength(0);
    expect(screen.queryByRole("link", { name: "پیام‌های دفتر" })).toBeNull();
  });
});
