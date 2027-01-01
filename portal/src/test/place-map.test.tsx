import { act, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { App } from "../App";
import { SessionProvider } from "../session";
import { puzzleResponse } from "./hcPuzzle";

// GitHub is slow at times: the usual 1 s for a wait and 5 s for a test were too short there.
configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 40_000 });

const CUSTOMER = { id: "c1", email: "c@customer.invalid", name: "سارا", role: "customer", isSenior: false, twoFactorEnabled: false };
let key: string | null, answer: Record<string, unknown> | null, found: unknown[] | null, saved: string | null, calls: { method: string; url: string; body: Record<string, unknown> | undefined }[], detail: Record<string, unknown>;
beforeEach(() => {
  key = "web.test"; answer = { address: "تهران، خیابان اول", neighbourhood: "ونک" }; saved = null; calls = [];
  found = [{ title: "میدان نمونه", address: "تهران", lat: 35.7, lng: 51.4 }, { title: "خیابان نمونه", address: "تهران", lat: 35.71, lng: 51.41 }];
  detail = { code: "PC-1", type: "remote", status: "awaiting_choice", category: "x", description: "x", os: null, tool: null, contactMethod: null, preferredDate: null, preferredSlot: null, visitChoice: null, address: null, publicNote: null, appointment: null, createdAt: "2026-12-28T07:00:00Z",
    events: [], money: { quotes: [], home: false, confirmHours: 48, disputeHours: 48, creditToman: 7000, welcome: { percent: 0, left: 0 } }, handover: { text: "باید حضوری دیده شود", fee: 50, officeOnly: false } };
  globalThis.fetch = vi.fn(async (raw: string, init?: RequestInit) => {
    const url = String(raw), method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    const out = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    if (url === "/api/me") return out(CUSTOMER);
    if (url === "/api/map") return out({ key });
    if (url.startsWith("/api/map/address")) return answer ? out(answer) : out({}, 500);
    if (url.startsWith("/api/map/search")) return found ? out({ items: found }) : out({}, 500);
    if (url === "/api/human-check") return puzzleResponse();
    if (url === "/api/office-days") return out({ days: [{ day: "2027-01-02", slots: [0, 1] }] });
    if (url === "/api/presence") return out({ freeNow: 0, urgentFeeCredits: 0, urgentMinutes: 15, visitFeeCredits: 50, creditToman: 7000 });
    if (url === "/api/customer/credit-check") return out({ available: 80, freeUrgent: false, paying: false });
    if (url === "/api/customer/me") return out({ name: "سارا", phone: "0912", contactMethod: null, address: saved, devices: [] });
    if (url === "/api/customer/requests/PC-1") return out(detail);
    if (url === "/api/requests" && method === "POST") return out({ code: "PC-1" }, 201);
    return out({});
  }) as unknown as typeof fetch;
});
const show = (path: string) => render(<SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>);
const frame = () => screen.getByTitle("نقشهٔ تهران برای انتخاب جای تو") as HTMLIFrameElement;
const say = (data: unknown, source: unknown = frame().contentWindow) => act(() => { window.dispatchEvent(new MessageEvent("message", { data, source: source as Window })); });
/** The frame is on the page and the page hears it; a message sent before that would be lost. */
const listening = () => waitFor(() => { say({ type: "ready" }); expect(frame().parentElement!.dataset.ready).toBe("true"); });
const moved = (lat: number, lng: number) => say({ type: "moved", lat, lng, byUser: true });
const address = () => screen.getByLabelText(/^نشانی/) as HTMLTextAreaElement, hood = () => screen.getByLabelText("محله") as HTMLInputElement;
const lookups = () => calls.filter((c) => c.url.startsWith("/api/map/address")).length;
const posted = (url: string) => calls.find((c) => c.method === "POST" && c.url === url)?.body;
/** The normal form with a home visit chosen, the map ready. */
const open = async () => {
  show("/dashboard/my/new?type=onsite");
  fireEvent.click(await screen.findByLabelText("کارشناس پیش من بیاید"));
  await listening();
  const tell = vi.spyOn(frame().contentWindow!, "postMessage");
  say({ type: "loaded" }); say({ type: "ready" });
  return tell;
};
const pickDay = async () => { await screen.findByText("روز پیشنهادی"); fireEvent.click(screen.getAllByRole("button").find((b) => b.className === "day" && !(b as HTMLButtonElement).disabled)!); };

it("is asked for only with a home visit; the sealed frame gets the web key, a position and the theme", async () => {
  show("/dashboard/my/new?type=onsite");
  const home = await screen.findByLabelText("کارشناس پیش من بیاید");
  expect(calls.some((c) => c.url === "/api/map")).toBe(false);
  fireEvent.click(home);
  await listening();
  expect(frame().getAttribute("sandbox")).toBe("allow-scripts");
  const tell = vi.spyOn(frame().contentWindow!, "postMessage");
  say({ type: "loaded" });
  expect(tell).toHaveBeenCalledWith({ type: "init", key: "web.test", lat: 35.7204, lng: 51.4036, dark: false }, "*");
});

it("a moved map fills address and neighbourhood, and the booking carries the point", async () => {
  await open();
  moved(35.72041, 51.40361); // a zoom: no choice
  say({ type: "moved", lat: 35.7, lng: 51.4, byUser: true }, window); say({ type: "moved", lat: "x", lng: 51.4, byUser: true }); say(null); // strangers and nonsense
  await new Promise((r) => setTimeout(r, 700));
  expect(lookups()).toBe(0);
  moved(35.71, 51.41);
  await waitFor(() => expect(address().value).toBe("تهران، خیابان اول"));
  expect(hood().value).toBe("ونک");
  answer = { address: null, neighbourhood: null };
  moved(35.73, 51.42); // the old pin's address never goes out with this one
  expect([address().value, hood().value]).toEqual(["", ""]);
  expect(await screen.findByText("نشانی این نقطه پیدا نشد؛ خودت آن را بنویس.")).toBeTruthy();
  fireEvent.change(address(), { target: { value: "خیابان خودم ۵" } }); fireEvent.change(hood(), { target: { value: "یوسف‌آباد" } });
  const n = lookups(); moved(35.74, 51.43);
  expect(screen.getByText(/نشانی‌ای که خودت نوشتی ماند/)).toBeTruthy();
  await new Promise((r) => setTimeout(r, 700));
  expect([address().value, hood().value, lookups()]).toEqual(["خیابان خودم ۵", "یوسف‌آباد", n]);
  await pickDay();
  fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" }));
  await waitFor(() => expect(posted("/api/requests")).toMatchObject({ visitChoice: "visit", address: "خیابان خودم ۵", neighbourhood: "یوسف‌آباد", location: { lat: 35.74, lng: 51.43 } }));
});

it("a point outside Tehran stops the form until it is moved; choosing the office forgets the place", async () => {
  await open();
  moved(35.2, 51.4);
  expect(screen.getByText(/این نقطه بیرون از تهران است/)).toBeTruthy();
  const search = screen.getByRole("combobox", { name: "جایت را روی نقشه پیدا کن" }) as HTMLInputElement;
  expect(search.checkValidity()).toBe(false);
  moved(35.71, 51.41);
  expect(search.checkValidity()).toBe(true);
  await waitFor(() => expect(address().value).toBe("تهران، خیابان اول"));
  fireEvent.click(document.querySelector("input[name=visit][value=office]")!);
  await pickDay();
  fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" }));
  await waitFor(() => expect(posted("/api/requests")).toBeTruthy());
  for (const k of ["location", "address", "neighbourhood"]) expect(posted("/api/requests")).not.toHaveProperty(k);
});

it("search by keyboard: nothing chosen until Enter on an item; Escape closes; a failed or empty search says so", async () => {
  const tell = await open();
  const search = screen.getByRole("combobox", { name: "جایت را روی نقشه پیدا کن" });
  fireEvent.change(search, { target: { value: "نمونه" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(await screen.findAllByRole("option")).toHaveLength(2);
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.queryAllByRole("option")).toHaveLength(0);
  fireEvent.keyDown(search, { key: "Enter" });
  await screen.findAllByRole("option");
  fireEvent.keyDown(search, { key: "ArrowUp" });
  expect(search).toHaveAttribute("aria-activedescendant", "place-1");
  fireEvent.keyDown(search, { key: "Enter" });
  expect(tell).toHaveBeenCalledWith({ type: "go", lat: 35.71, lng: 51.41 }, "*");
  await waitFor(() => expect(address().value).toBe("تهران، خیابان اول"));
  found = []; fireEvent.change(search, { target: { value: "zzz" } }); fireEvent.keyDown(search, { key: "Enter" });
  expect(await screen.findByText(/چیزی پیدا نشد/)).toBeTruthy();
  found = null; fireEvent.keyDown(search, { key: "Enter" });
  expect(await screen.findByText(/الان نمی‌توانیم جست‌وجو کنیم/)).toBeTruthy();
});

it("a saved address stays, and the map still fills the empty neighbourhood", async () => {
  saved = "نشانی ذخیره‌شده ۷";
  await open();
  expect(address().value).toBe(saved);
  moved(35.71, 51.41);
  await waitFor(() => expect(hood().value).toBe("ونک"));
  expect(address().value).toBe(saved);
  expect(screen.getByText(/نشانی‌ای که خودت نوشتی ماند/)).toBeTruthy();
});

it("an answer for an older pin is ignored, also when the next move comes before the page is drawn", async () => {
  await open();
  const real = globalThis.fetch; let late!: (r: Response) => void;
  globalThis.fetch = vi.fn((url: string, init?: RequestInit) => String(url).includes("lat=35.7&") ? new Promise<Response>((r) => { late = r; }) : real(url, init)) as unknown as typeof fetch;
  moved(35.7, 51.4);
  await waitFor(() => expect(late).toBeTruthy());
  answer = { address: null, neighbourhood: null };
  moved(35.73, 51.42);
  await act(async () => { late(new Response(JSON.stringify({ address: "نشانی کهنه", neighbourhood: "کهنه" }), { status: 200 })); });
  expect([address().value, hood().value]).toEqual(["", ""]);
  // two moves in one go, right after the map wrote the fields
  answer = { address: "تهران، خیابان اول", neighbourhood: "ونک" };
  moved(35.74, 51.42);
  await waitFor(() => expect(address().value).toBe("تهران، خیابان اول"));
  answer = { address: "تهران، خیابان دوم", neighbourhood: "یوسف‌آباد" };
  act(() => { for (const lat of [35.75, 35.76]) window.dispatchEvent(new MessageEvent("message", { data: { type: "moved", lat, lng: 51.42, byUser: true }, source: frame().contentWindow })); });
  await waitFor(() => expect([address().value, hood().value]).toEqual(["تهران، خیابان دوم", "یوسف‌آباد"]));
});

it("choosing a found place ends the search that was still waiting", async () => {
  await open();
  const search = screen.getByRole("combobox", { name: "جایت را روی نقشه پیدا کن" });
  fireEvent.change(search, { target: { value: "نمونه" } }); fireEvent.keyDown(search, { key: "Enter" });
  await screen.findAllByRole("option");
  const n = calls.filter((c) => c.url.startsWith("/api/map/search")).length;
  fireEvent.change(search, { target: { value: "نمونه‌ا" } });
  fireEvent.click(screen.getAllByRole("option")[0]);
  await new Promise((r) => setTimeout(r, 900));
  expect(calls.filter((c) => c.url.startsWith("/api/map/search"))).toHaveLength(n);
  expect(screen.queryAllByRole("option")).toHaveLength(0);
});

it("the customer's yes to an offered home visit carries the point", async () => {
  detail = { ...detail, type: "onsite", status: "assigned", visitChoice: "office", handover: null, homeOffer: { fee: 50 } };
  show("/dashboard/my/requests/PC-1");
  await listening();
  await act(async () => {}); // the page listens to the map only after its effects ran
  say({ type: "loaded" }); say({ type: "ready" }); moved(35.71, 51.41);
  await waitFor(() => expect(hood().value).toBe("ونک"));
  await pickDay();
  fireEvent.click(screen.getByLabelText(/^با آمدن کارشناس موافقم/));
  fireEvent.click(screen.getByRole("button", { name: "موافقم؛ کارشناس بیاید" }));
  await waitFor(() => expect(posted("/api/customer/requests/PC-1/home")).toMatchObject({ location: { lat: 35.71, lng: 51.41 }, neighbourhood: "ونک" }));
});

it("«جای من»: refused, outside Tehran, late, and inside", async () => {
  await open();
  let done!: (lat: number, lng: number) => void, refuse!: () => void;
  Object.defineProperty(navigator, "geolocation", { configurable: true, value: { getCurrentPosition: (ok: (g: unknown) => void, no: () => void) => { done = (latitude, longitude) => ok({ coords: { latitude, longitude } }); refuse = no; } } });
  const me = screen.getByRole("button", { name: "جای من" });
  fireEvent.click(me); act(() => refuse()); expect(screen.getByText(/جایت را از مرورگر نگرفتیم/)).toBeTruthy();
  fireEvent.click(me); act(() => done(32.6, 51.6)); expect(screen.getByText(/الان بیرون از تهران هستی/)).toBeTruthy();
  fireEvent.click(me); act(() => done(35.75, 51.35));
  await waitFor(() => expect(calls.some((c) => c.url === "/api/map/address?lat=35.75&lng=51.35")).toBe(true));
  fireEvent.click(me); moved(35.74, 51.44); act(() => done(35.8, 51.5)); // too late: they chose another place
  await waitFor(() => expect(lookups()).toBe(2));
  expect(calls.some((c) => c.url.includes("51.5"))).toBe(false);
});

it.each(["nokey", "failed"])("%s: no map, and the form still sends", async (mode) => {
  if (mode === "nokey") key = null;
  show("/dashboard/my/new?type=onsite");
  fireEvent.click(await screen.findByLabelText("کارشناس پیش من بیاید"));
  if (mode === "failed") { await listening(); say({ type: "loaded" }); say({ type: "failed" }); }
  await waitFor(() => expect(calls.some((c) => c.url === "/api/map")).toBe(true));
  expect(screen.queryByTitle("نقشهٔ تهران برای انتخاب جای تو")).toBeNull();
  fireEvent.change(address(), { target: { value: "خیابان خودم ۵" } }); fireEvent.change(hood(), { target: { value: "ونک" } });
  await pickDay();
  fireEvent.click(screen.getByRole("button", { name: "ثبت درخواست" }));
  await waitFor(() => expect(posted("/api/requests")).toMatchObject({ address: "خیابان خودم ۵", neighbourhood: "ونک" }));
  expect(posted("/api/requests")).not.toHaveProperty("location");
});

it("the answer to a handover carries the point too", async () => {
  show("/dashboard/my/requests/PC-1");
  fireEvent.click(await screen.findByLabelText("کارشناس پیش من بیاید"));
  await listening();
  say({ type: "loaded" }); say({ type: "ready" }); moved(35.71, 51.41);
  await waitFor(() => expect(hood().value).toBe("ونک"));
  await pickDay();
  fireEvent.click(screen.getByLabelText(/^توضیح کارشناس را خواندم و هزینهٔ آمدن/));
  fireEvent.click(screen.getByRole("button", { name: "فرستادن درخواست حضوری" }));
  await waitFor(() => expect(posted("/api/customer/requests/PC-1/place")).toMatchObject({ place: "visit", address: "تهران، خیابان اول", neighbourhood: "ونک", location: { lat: 35.71, lng: 51.41 }, cost: 50 }));
});
