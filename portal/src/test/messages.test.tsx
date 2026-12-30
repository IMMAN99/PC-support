import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { MessageBell, MESSAGE_TEXT } from "../components/MessageBell";

type Item = { id: string; kind: string; code: string | null; count: number | null; rush: string | null; link: string; createdAt: string; unread: boolean };
const item = (n: number, o: Partial<Item> = {}): Item => ({ id: `m${n}`, kind: "request_new", code: `PC-AAAAA${n}`, count: null, rush: null, link: "/dashboard/tech", createdAt: new Date(Date.UTC(2026, 11, 23, 9, n)).toISOString(), unread: true, ...o });
let items: Item[] = [], calls: { url: string; body: unknown }[] = [], fail = false, unread: number | null = null;
const gets = () => calls.filter((c) => c.url === "/api/messages").length;
const tones = vi.fn();
class FakeAudio {
  currentTime = 0; destination = {}; state = "running"; resume = async () => {};
  createOscillator() { return { frequency: { value: 0 }, connect: () => {}, start: tones, stop: () => {} }; }
  createGain() { return { gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }, connect: () => {} }; }
}
const popups: { title: string; body?: string }[] = [];
class FakeNotification { static permission = "default"; static requestPermission = async () => (FakeNotification.permission = "granted"); onclick = null; close() {} constructor(title: string, o?: { body?: string }) { popups.push({ title, body: o?.body }); } }
const Where = () => <p>{useLocation().pathname}</p>;
const show = () => render(<MemoryRouter initialEntries={["/x"]}><MessageBell /><Routes><Route path="*" element={<Where />} /></Routes></MemoryRouter>);
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const bell = () => screen.getByRole("button", { name: /^پیام‌ها/ });
const hidden = (v: boolean) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (v ? "hidden" : "visible") }); act(() => { document.dispatchEvent(new Event("visibilitychange")); }); };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  items = []; calls = []; fail = false; unread = null; tones.mockClear(); popups.length = 0; localStorage.clear(); FakeNotification.permission = "default";
  Object.assign(window, { AudioContext: FakeAudio, Notification: FakeNotification });
  globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (fail) return new Response("{}", { status: 500 });
    const one = /messages\/(.+)\/read$/.exec(String(url)), all = String(url).endsWith("read-all");
    if (one || all) { await new Promise((r) => setTimeout(r, 50)); items = items.map((i) => (all || i.id === one![1] ? { ...i, unread: false } : i)); }
    return new Response(JSON.stringify(String(url) === "/api/messages" ? { unread: unread ?? items.filter((i) => i.unread).length, items } : {}), { status: 200 });
  }) as unknown as typeof fetch;
});
afterEach(() => { vi.useRealTimers(); Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" }); });

describe("the message bell", () => {
  it("shows the unread number in Persian digits, also to a screen reader, and at most ۹۹+", async () => {
    items = [item(1), item(2), item(3, { unread: false })];
    show(); await tick(0);
    expect(bell()).toHaveAccessibleName("پیام‌ها، ۲ تازه");
    expect(bell()).toHaveTextContent("۲");
    unread = 120; await tick(20_000);
    expect(bell()).toHaveTextContent("۹۹+");
    unread = 0; await tick(20_000);
    expect(bell()).toHaveAccessibleName("پیام‌ها");
  });
  it("asks every 20 seconds, never twice at once, and at once when the tab comes back", async () => {
    show(); await tick(0); expect(gets()).toBe(1);
    await tick(19_000); expect(gets()).toBe(1);
    await tick(1_000); expect(gets()).toBe(2);
    hidden(true); await tick(0); expect(gets()).toBe(2);
    hidden(false); await tick(0); expect(gets()).toBe(3);
    let done = () => {};
    const slow = globalThis.fetch; globalThis.fetch = vi.fn(() => new Promise<Response>((r) => { done = () => r(new Response(JSON.stringify({ unread: 0, items: [] }))); })) as unknown as typeof fetch;
    await tick(20_000); await tick(20_000); await tick(20_000);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    done(); globalThis.fetch = slow; await tick(20_000); expect(gets()).toBe(4);
  });
  it("a failed question keeps the last list", async () => {
    items = [item(1)]; show(); await tick(0);
    fail = true; await tick(20_000);
    expect(bell()).toHaveTextContent("۱");
  });
  it("opens the list; a message goes to its page and is read; Escape closes and gives the focus back", async () => {
    items = [item(1, { kind: "customer_note", link: "/dashboard/tech/requests/r1" }), item(2, { kind: "office_closed", code: null, count: 3, link: "/dashboard/office/reservations" })];
    show(); await tick(0);
    fireEvent.click(bell());
    const list = screen.getByRole("region", { name: "پیام‌ها" });
    expect(bell()).toHaveAttribute("aria-expanded", "true");
    expect(within(list).getByText("دفتر تعطیل شد؛ ۳ نوبت باید جابه‌جا شود")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "پیام‌ها" })).toBeNull();
    expect(bell()).toHaveFocus();
    fireEvent.click(bell());
    fireEvent.click(screen.getByRole("link", { name: /یادداشت تازهٔ مشتری/ })); await tick(0);
    expect(bell()).toHaveTextContent("۱");
    await tick(100);
    expect(screen.getByText("/dashboard/tech/requests/r1")).toBeInTheDocument();
    expect(calls.some((c) => c.url === "/api/messages/m1/read")).toBe(true);
    expect(screen.queryByRole("region", { name: "پیام‌ها" })).toBeNull();
    expect(bell()).toHaveTextContent("۱");
  });
  it("«همه را خواندم» reads up to the newest one shown", async () => {
    items = [item(5), item(2)]; show(); await tick(0);
    fireEvent.click(bell());
    fireEvent.click(screen.getByRole("button", { name: "همه را خواندم" })); await tick(100);
    expect(calls.find((c) => c.url === "/api/messages/read-all")!.body).toEqual({ until: item(5).createdAt });
    expect(bell()).toHaveAccessibleName("پیام‌ها");
  });
  it("a sound for a new message, not for the first list; it can be turned off for this device", async () => {
    items = [item(1)]; show(); await tick(0);
    fireEvent.pointerDown(document.body);
    expect(tones).not.toHaveBeenCalled();
    items = [item(2), ...items]; await tick(20_000);
    const once = tones.mock.calls.length; expect(once).toBeGreaterThan(0);
    await tick(20_000); expect(tones.mock.calls.length).toBe(once);
    fireEvent.click(bell()); fireEvent.click(screen.getByRole("switch", { name: "صدا" }));
    items = [item(3), ...items]; await tick(20_000);
    expect(tones.mock.calls.length).toBe(once);
    expect(localStorage.getItem("pp-msg-sound")).toBe("off");
  });
  it("two open tabs: one sound", async () => {
    show(); show(); await tick(0); fireEvent.pointerDown(document.body);
    items = [item(1)]; await tick(20_000);
    const both = tones.mock.calls.length;
    items = [item(2), item(1)]; await tick(20_000);
    expect(tones.mock.calls.length).toBe(both * 2);
    expect(both).toBe(2); // two short tones, from one tab
  });
  it("a second tab that was never touched doesn't take the sound away", async () => {
    show(); await tick(0); fireEvent.pointerDown(document.body);   // this tab may play; it asks at 20 and 40 seconds
    await tick(10_000); show(); await tick(0);                     // never pressed; asks at 30
    await tick(12_000); items = [item(1)]; await tick(9_000);
    expect(tones).not.toHaveBeenCalled();
    await tick(10_000);
    expect(tones.mock.calls.length).toBe(2);
    expect(localStorage.getItem("pp-msg-last")).toBe(item(1).createdAt);
  });
  it("an answer that was on its way while a message was read doesn't bring it back; a lost answer doesn't stop the asking", async () => {
    items = [item(1)]; show(); await tick(0);
    const normal = globalThis.fetch, old = JSON.stringify({ unread: 1, items: [item(1)] });
    let answer = () => {}; const signals: (AbortSignal | null | undefined)[] = [], posts: (AbortSignal | null | undefined)[] = [];
    globalThis.fetch = vi.fn((u: string, i?: RequestInit) => (String(u) === "/api/messages" ? new Promise<Response>((r) => { signals.push(i?.signal); answer = () => r(new Response(old)); }) : (posts.push(i?.signal), normal(u, i)))) as unknown as typeof fetch;
    await tick(20_000);
    fireEvent.click(bell()); fireEvent.click(screen.getByRole("button", { name: "همه را خواندم" }));
    expect(bell()).toHaveFocus();
    globalThis.fetch = normal; answer(); await tick(100);
    expect(bell()).toHaveAccessibleName("پیام‌ها");
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    // the «read» call can get lost as well
    expect(posts.length).toBe(1); expect(posts[0]).toBeInstanceOf(AbortSignal);
  });
  it("a pop-up only after it was turned on and only behind another tab, with nothing about the customer", async () => {
    show(); await tick(0);
    hidden(true); items = [item(1)]; await tick(20_000); expect(popups).toEqual([]);
    hidden(false); await tick(0);
    fireEvent.click(bell()); fireEvent.click(screen.getByRole("button", { name: "روشن کردن اعلان مرورگر" })); await tick(0);
    expect(screen.queryByRole("button", { name: "روشن کردن اعلان مرورگر" })).toBeNull();
    items = [item(2), ...items]; await tick(20_000); expect(popups).toEqual([]);
    hidden(true); items = [item(3, { kind: "customer_note" }), ...items]; await tick(20_000);
    expect(popups).toEqual([{ title: "یادداشت تازهٔ مشتری", body: undefined }]);
  });
  it("a phone browser that refuses pop-ups breaks nothing", async () => {
    FakeNotification.permission = "granted";
    Object.assign(window, { Notification: Object.assign(function () { throw new TypeError("Illegal constructor"); }, { permission: "granted" }) });
    show(); await tick(0); hidden(true); items = [item(1)]; await tick(20_000);
    expect(bell()).toHaveTextContent("۱");
  });
  it("has words for every kind the server knows, and copes with an unknown one", async () => {
    const { readFileSync } = await import("node:fs");
    const server = readFileSync("../backend/src/staff-messages/kinds.ts", "utf8");
    const body = server.slice(server.indexOf("export const KINDS = {"), server.indexOf("} satisfies"));
    const kinds = [...new Set([...body.matchAll(/^ {2}([a-z_]+): |, ([a-z_]+): ownJob/gm)].map((m) => m[1] ?? m[2]))].sort();
    expect(kinds.length).toBeGreaterThan(20);
    expect(Object.keys(MESSAGE_TEXT).sort()).toEqual(kinds);
    items = [item(1, { kind: "something_new" })]; show(); await tick(0); fireEvent.click(bell());
    expect(screen.getByRole("link", { name: /پیام تازه/ })).toBeInTheDocument();
  });
});
